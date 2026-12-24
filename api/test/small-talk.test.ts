import { expect, test } from 'bun:test'
import { replyToChat } from '../src/small-talk'

const reply = async (papers: number, text = ' Halo! ') => {
  let prompt = ''
  const { answer, cost } = await replyToChat({ message: 'halo', language: 'Indonesian', papers, generate: async (system) => ((prompt = system), { text, cost: 0.001 }) })
  return { answer, cost, prompt }
}

test('replies in the language of the message, without sources', async () => {
  const { answer, prompt } = await reply(2)
  expect(answer).toMatchObject({ type: 'answer', kind: 'chat', content: 'Halo!', sources: [], cost: 0.001 })
  expect(prompt).toContain('Reply in Indonesian')
})

test('knows whether the library is empty', async () => {
  expect((await reply(0)).prompt).toContain('The library is empty')
  expect((await reply(2)).prompt).not.toContain('The library is empty')
})

test('hands a question over instead of replying to it', async () => {
  expect(await reply(2, 'NEEDS_SEARCH')).toMatchObject({ answer: null, cost: 0.001 })
  expect(await reply(2, '**NEEDS_SEARCH**\nCoba kirim ulang.')).toMatchObject({ answer: null })
  expect((await reply(2)).prompt).toContain('NEEDS_SEARCH')
})
