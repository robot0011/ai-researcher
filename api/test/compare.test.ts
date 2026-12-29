import { expect, test } from 'bun:test'
import type { AgentEvent, FoundSource } from '../src/agent'
import { type CompareOptions, runComparison } from '../src/compare'
import { LLMError } from '../src/llm'
import { joinPage } from '../src/table-rows'

const papers = [{ uid: 'a', title: 'Alpha paper' }, { uid: 'b', title: 'Beta paper' }, { uid: 'c', title: 'Gamma paper' }]
const passage = (id: string, text: string): FoundSource => ({ id, paperUid: 'a', title: 'Alpha paper', page: 1, text })
const facts = [passage('p1', 'Alpha sorts all results in 3 steps.'), passage('p2', 'Beta sorts nothing at all, whatever comes.'), passage('p3', 'Gamma guesses the order of the results.')]
const table = passage('t', 'Method NQ WQ Alpha 54.9 47.7 Beta 29.0 50.7 Gamma 30.0 40.0 Table 1: Results.')
const names = ['Alpha', 'Beta', 'Gamma']
const things = (count: number) => names.slice(0, count).map((name) => ({ name, spellings: [] }))
const good = [
  { thing: 1, text: 'Sorts in 3 steps', quote: 'Alpha sorts all results', source: 1 },
  { thing: 2, text: 'Does not sort', quote: 'Beta sorts nothing at all', source: 2 },
  { thing: 3, text: 'Guesses', quote: 'Gamma guesses the order', source: 3 },
]
const columns = [{ dataset: 'NQ', metric: 'EM', main: true }, { dataset: 'WQ', metric: 'EM', main: true }]

type Reply = unknown | ((user: string) => unknown)
async function run(replies: Record<string, Reply>, options: Partial<CompareOptions> = {}) {
  const asked: { name: string; user: string }[] = []
  const events: AgentEvent[] = []
  let needed: unknown
  for await (const event of runComparison({
    question: 'Compare them', papers, picked: false,
    openings: async () => [],
    locate: async (all) => all.map(() => true),
    pages: async () => [joinPage([table])],
    search: async () => facts,
    generate: async (name, _system, user) => {
      asked.push({ name, user })
      const reply = { 'choose-aspects': { aspects: [{ label: 'Sorting', query: 'how it sorts' }], scores: false }, 'fill-row': { cells: good }, conclude: { points: [] }, ...replies }[name] as Reply
      return { text: JSON.stringify(typeof reply === 'function' ? reply(user) : reply), cost: 0.001 }
    },
    ...options,
  })) event.type === 'needs_papers' ? (needed = event) : events.push(event)
  return { asked, events, needed, answer: events.at(-1) as Extract<AgentEvent, { type: 'answer' }> }
}
const request = (count: number) => ({ things: things(count), aspect: null, language: 'English' })

test('compares two or three things in one table, with a source in every cell and the cost of all calls', async () => {
  const two = await run({ 'read-request': request(2), conclude: { points: [{ text: 'Only Alpha sorts.', rows: [1] }, { text: 'It is 99 times faster.', rows: [1] }, { text: 'Rests on nothing.', rows: [] }] } })
  expect(two.answer.content).toContain('|  | **Alpha** | **Beta** |\n| --- | --- | --- |\n| **Sorting** | Sorts in 3 steps [1] | Does not sort [2] |')
  expect(two.answer.content).toStartWith('- Only Alpha sorts.\n\n')
  expect(two.answer.content).not.toContain('99')
  expect(two.answer.content).not.toContain('Rests')
  expect(two.answer.sources.map((s) => [s.number, s.id])).toEqual([[1, 'p1'], [2, 'p2']])
  expect(two.answer.cost).toBeCloseTo(0.004)
  expect((await run({ 'read-request': request(3) })).answer.content).toContain('| **Sorting** | Sorts in 3 steps [1] | Does not sort [2] | Guesses [3] |')
})

test('drops a cell with an invented quote or number, and asks once more for the empty cell only', async () => {
  let calls = 0
  const { answer } = await run({
    'read-request': request(2),
    'fill-row': () => ++calls === 1
      ? { cells: [good[0], { ...good[1], text: 'Sorts in 7 steps' }] }
      : { cells: [{ ...good[0], text: 'Changed' }, { ...good[1], quote: 'Beta sorts everything twice' }] },
  })
  expect(calls).toBe(2)
  expect(answer.content).toContain('| **Sorting** | Sorts in 3 steps [1] | Not reported |')
})

test('says which thing the library lacks, and compares the others if two are left', async () => {
  const locate = async (all: { name: string }[]) => all.map((t) => t.name !== 'Beta')
  const none = await run({ 'read-request': request(2) }, { locate })
  expect(none.answer).toMatchObject({ content: 'Not compared: no paper in this project names Beta.', missing: true, sources: [] })
  expect(none.asked).toHaveLength(1)
  const left = await run({ 'read-request': request(3), 'fill-row': { cells: [good[0], { ...good[2], thing: 2 }] } }, { locate })
  expect(left.answer.content).toStartWith('No paper in this project names Beta, so it is left out.')
  expect(left.answer.content).toContain('| **Sorting** | Sorts in 3 steps [1] | Guesses [2] |')
})

test('asks the user to pick papers when the request does not name two to five things', async () => {
  for (const reply of [{ things: [], language: 'English' }, { things: Array(6).fill({ name: 'Alpha', spellings: [] }), language: 'English' }]) {
    const { needed, asked } = await run({ 'read-request': reply })
    expect(needed).toMatchObject({ type: 'needs_papers', task: 'compare' })
    expect(asked).toHaveLength(1)
  }
})

test('compares the picked papers, whatever the model calls them', async () => {
  const seen: unknown[] = []
  const locate = async (all: { paperUid?: string | null }[]) => { seen.push(all.map((t) => t.paperUid)); return all.map(() => true) }
  await run({ 'read-request': { things: [{ name: 'Beta', paper: 2 }, { name: 'Alpha', paper: 1 }], language: 'English' } }, { picked: true, papers: papers.slice(0, 2), locate })
  expect(seen).toEqual([['a', 'b']])
  await expect(run({ 'read-request': { things: [{ name: 'Alpha', paper: 1 }], language: 'English' } }, { picked: true, papers: papers.slice(0, 2) })).rejects.toThrow('did not understand')
})

test('believes that a thing is a certain paper only if the title fits', async () => {
  const seen: unknown[] = []
  const locate = async (all: { paperUid?: string | null }[]) => { seen.push(all.map((t) => t.paperUid)); return all.map(() => true) }
  await run({ 'read-request': { things: [{ name: 'Alpha', paper: 1 }, { name: 'Mamba', paper: 2 }], language: 'English' } }, { locate })
  expect(seen).toEqual([['a', null]])
})

const scored = { aspects: [{ label: 'Sorting', query: 'how it sorts' }], scores: true }
test('copies the scores of all things from one table, and marks unequal conditions', async () => {
  const fair = await run({ 'read-request': request(3), 'choose-aspects': scored, 'read-scores': { set: 1, columns, bases: [null, null, null], difference: null } })
  expect(fair.answer.content).toContain('| **NQ** (EM) | 54.9, Alpha [4] | 29.0, Beta [4] | 30.0, Gamma [4] | Same table |')
  const unfair = await run({ 'read-request': request(2), 'choose-aspects': scored, 'read-scores': { set: 1, columns, bases: ['7B', '13B'], difference: null } })
  expect(unfair.answer.content).toContain('| 54.9, Alpha, 7B [3] | 29.0, Beta, 13B [3] | **Not equal** |')
})

test('keeps the rest and says so when the scores, a row or the conclusion fail', async () => {
  const wrong = await run({ 'read-request': request(2), 'choose-aspects': scored, 'read-scores': { set: 1, columns: columns.slice(1), bases: [null, null] } })
  expect(wrong.answer.content).toContain('The scores could not be read this time')
  expect(wrong.answer.content).toContain('Sorts in 3 steps')
  const aspects = [{ label: 'Sorting', query: 'how it sorts' }, { label: 'Speed', query: 'how fast it is' }]
  const fail = () => { throw new LLMError('Too late.', { cause: new Error() }) }
  const partly = await run({ 'read-request': request(2), 'choose-aspects': { aspects }, 'fill-row': (user: string) => (user.includes('Aspect: Speed') ? fail() : { cells: good }), conclude: fail })
  expect(partly.answer.content).toContain('Could not be read this time: Speed.')
  expect(partly.answer.content).toContain('The conclusion could not be written')
  await expect(run({ 'read-request': request(2), 'fill-row': fail })).rejects.toThrow('Too late.')
})
