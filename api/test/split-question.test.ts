import { expect, test } from 'bun:test'
import { LLMError } from '../src/llm'
import { mergeParts, splitQuestion } from '../src/split-question'

const papers = [{ uid: 'a', title: 'Alpha' }, { uid: 'b', title: 'Beta <b>' }]

const split = (...replies: unknown[]) => {
  const seen: string[] = []
  const run = splitQuestion({
    question: 'How large are Alpha and Beta?',
    papers,
    generate: async (_, user) => {
      seen.push(user)
      return { text: JSON.stringify(replies.shift()), cost: 0.001 }
    },
  })
  return { run, seen }
}

test('each part is searched in the paper it is about', async () => {
  const { run, seen } = split({ searches: [{ query: 'size of Alpha', paper: 1 }, { query: 'size of Beta', paper: 2 }] })
  expect(await run).toEqual({ searches: [{ query: 'size of Alpha', paperUid: 'a' }, { query: 'size of Beta', paperUid: 'b' }], cost: 0.001 })
  expect(seen[0]).toContain('2. Beta &lt;b>')
})

test('one part is searched again only when its paper is known', async () => {
  expect((await split({ searches: [{ query: 'size', paper: 1 }] }).run).searches).toEqual([{ query: 'size', paperUid: 'a' }])
  expect((await split({ searches: [{ query: 'size of Alpha', paper: null }] }).run).searches).toEqual([])
  expect((await split({ searches: [] }).run).searches).toEqual([])
})

test('a paper that does not exist becomes a search of the whole library', async () => {
  const { searches } = await split({ searches: [{ query: 'size of Alpha', paper: 9 }, { query: 'size of Beta', paper: null }] }).run
  expect(searches.map((s) => s.paperUid)).toEqual([null, null])
})

test('takes at most four parts and each once', async () => {
  const one = { query: 'size of Alpha', paper: 1 }
  const { searches } = await split({ searches: [one, one, ...['p', 'q', 'r', 's'].map((n) => ({ query: `size of ${n}`, paper: null }))] }).run
  expect(searches).toHaveLength(4)
  expect(new Set(searches.map((s) => s.query)).size).toBe(4)
})

test('asks once more after an unusable reply, and never falls back to a default', async () => {
  expect((await split({ parts: 1 }, { searches: [] }).run).cost).toBe(0.002)
  await expect(split({ parts: 1 }, { parts: 1 }).run).rejects.toBeInstanceOf(LLMError)
})

test('every part gets its best passage in before any part gets its second', () => {
  const passage = (uid: string) => ({ uid })
  const merged = mergeParts([[passage('1'), passage('2'), passage('3')], [passage('4'), passage('1')], [passage('5')]], 5)
  expect(merged.map((p) => p.uid)).toEqual(['1', '4', '5', '2', '3'])
})
