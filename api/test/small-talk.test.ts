import { expect, test } from 'bun:test'
import { replyToChat } from '../src/small-talk'

const reply = async (papers: number) => {
  let prompt = ''
  const answer = await replyToChat({ message: 'halo', language: 'Indonesian', papers, generate: async (system) => ((prompt = system), { text: ' Halo! ', cost: 0.001 }) })
  return { answer, prompt }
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
