import { expect, test } from 'bun:test'
import { LLMError } from '../src/llm'
import { planSearch } from '../src/search-plan'

const plan = (...replies: unknown[]) => {
  const seen: string[] = []
  const run = planSearch({
    question: 'Which papers use X?',
    generate: async (system, user) => {
      seen.push(system, user)
      return { text: JSON.stringify(replies.shift()), cost: 0.001 }
    },
  })
  return { run, seen }
}

test('a question about one place in the papers is answered without the graph', async () => {
  expect(await plan({ kind: 'text', links: [] }).run).toEqual({ kind: 'text', links: [], cost: 0.001 })
  expect((await plan({ kind: 'text', links: [{ name: 'Xa', relation: 'USES' }] }).run).links).toEqual([])
})

test('a list names the links to open first, at most two and each once', async () => {
  const links = [{ name: 'Xa', relation: 'USES' }, { name: 'Xa', relation: 'USES' }, { name: 'Yb' }, { name: 'Zc', relation: 'USES' }]
  expect((await plan({ kind: 'list', links }).run).links).toEqual([{ name: 'Xa', relation: 'USES' }, { name: 'Yb', relation: null }])
})

test('asks once more after an unusable reply, and never falls back to a default', async () => {
  const good = { kind: 'chain', links: [{ name: 'Xa', relation: null }] }
  expect(await plan({ kind: 'delete' }, good).run).toEqual({ ...good, cost: 0.002 } as any)
  // A plan for the graph that names nothing cannot be followed.
  await expect(plan({ kind: 'list', links: [] }, { kind: 'list', links: [{ name: 'Xa', relation: 'EATS' }] }).run).rejects.toBeInstanceOf(LLMError)
})
