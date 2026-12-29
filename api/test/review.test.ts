import { expect, test } from 'bun:test'
import type { FoundSource } from '../src/agent'
import { LLMError } from '../src/llm'
import { type ReviewOptions, type ReviewStep, planQuestions, reviewPapers, withoutSteps } from '../src/review'

const papers = ['a', 'b', 'c'].map((uid) => ({ uid, title: `Paper ${uid}` }))
const passage = (uid: string): FoundSource => ({ id: `${uid}1`, paperUid: uid, title: uid, page: 3, text: `In paper ${uid} the accuracy falls by five points.` })
const claim = (uid: string, more = {}) => ({ claim: `Accuracy falls in ${uid}`, conditions: 'ten passages', quote: `In paper ${uid} the accuracy falls`, ...more })

const other = (uid: string) => claim(uid, { quote: 'the accuracy falls by' })
// Two questions. The claims answer the first one unless a test says otherwise.
const answers = (first: unknown[], second: unknown[] = []) => ({ answers: [{ question: 1, claims: first }, { question: 2, claims: second }] })
const shown = { change: 'more passages', effect: 'accuracy falls', measured: true }
const check = (pair: number, more = {}) => ({ pair, first: shown, second: shown, same_change: true, same_effect: true, comparable: true, why: 'Checked.', ...more })
const agree = { checks: [check(1), check(2, { same_effect: false, comparable: false })] }
const review = (read: (uid: string) => unknown, link: unknown = { themes: [], pairs: [] }, options: Partial<ReviewOptions> = {}, checks: unknown = agree) => withoutSteps(reviewPapers({
  topic: 'when retrieval hurts', questions: ['more passages?', 'wrong passages?'], papers,
  openPaper: async (uid) => [passage(uid)],
  generate: async (name, _system, user) => {
    if (name === 'describe-paper') return { text: '{}', cost: 0 }
    const reply = name === 'read-for-review' ? read(/paper="(\w)"/.exec(user)?.[1] ?? '') : name === 'check-links' ? checks : link
    return { text: typeof reply === 'string' ? reply : JSON.stringify(reply), cost: 0.001 }
  },
  ...options,
}))

test('every paper is read on its own, and claims keep their paper, page and conditions', async () => {
  const { claims, cost, failed } = await review((uid) => answers([claim(uid)]))
  expect(claims.map((c) => [c.id, c.paper.uid, c.source.id, c.conditions])).toEqual([[1, 'a', 'a1', 'ten passages'], [2, 'b', 'b1', 'ten passages'], [3, 'c', 'c1', 'ten passages']])
  expect(failed).toEqual([])
  expect(cost).toBeCloseTo(0.007)
})

test('a claim whose quote is not in the passages is dropped and counted', async () => {
  const { claims, dropped } = await review((uid) => answers([claim(uid, uid === 'b' ? { quote: 'Accuracy rises by fifty points' } : {}), claim(uid, { quote: 'the' })]))
  expect(claims.map((c) => c.paper.uid)).toEqual(['a', 'c'])
  expect(dropped).toBe(8)
})

test('keeps two claims for each question', async () => {
  const { claims } = await review((uid) => (uid === 'a' ? answers([claim(uid), other(uid), claim(uid, { quote: 'falls by five points' })], [claim(uid, { quote: 'falls by five points' })]) : answers([])))
  expect(claims.map((c) => c.question)).toEqual([1, 1, 2])
})

test('reads every paper twice, and keeps a finding once', async () => {
  let reading = 0
  const { claims } = await review((uid) => {
    if (uid !== 'a') return answers([])
    return ++reading === 1 ? answers([claim(uid)], [claim(uid, { quote: 'accuracy falls by five points' })]) : answers([claim(uid, { quote: 'paper a the accuracy falls by' }), claim(uid, { quote: 'In paper a the accuracy' })])
  })
  expect(claims.map((c) => [c.question, c.quote])).toEqual([[1, 'In paper a the accuracy falls'], [1, 'paper a the accuracy falls by'], [2, 'accuracy falls by five points']])
})

test('a reader that skips a question is asked again, and then counts as failed', async () => {
  let asked = 0
  const { failed, claims } = await review((uid) => {
    if (uid === 'a') return { answers: [{ question: 1, claims: [] }] }
    return uid === 'b' && asked++ === 0 ? { answers: [] } : answers([claim(uid)])
  })
  expect(failed.map((p) => p.uid)).toEqual(['a'])
  expect(claims.map((c) => c.paper.uid)).toEqual(['b', 'c'])
})

test('every reader gets the same numbered questions', async () => {
  const prompts: string[] = []
  await withoutSteps(reviewPapers({ topic: 't', questions: ['one?', 'two?'], papers, openPaper: async (uid) => [passage(uid)], generate: async (name, _system, user) => { if (name === 'read-for-review') prompts.push(user); return { text: JSON.stringify(answers([])), cost: 0 } } }))
  expect(prompts.map((p) => p.includes('1. one?\n2. two?'))).toEqual(Array(6).fill(true))
})

test('plans three to five questions, asks once more when the reply is unusable, and then fails', async () => {
  const plan = async (...replies: unknown[]) => planQuestions('t', async () => ({ text: JSON.stringify({ questions: replies.shift() }), cost: 0.001 }))
  expect(await plan(['a?'], ['a?', 'b?', 'c?'])).toEqual({ questions: ['a?', 'b?', 'c?'], cost: 0.002 })
  expect(plan('x', ['a?'])).rejects.toThrow(LLMError)
})

test('the passage that holds the quote is the evidence', async () => {
  const { claims } = await review((uid) => answers([claim(uid)]), undefined, {
    openPaper: async (uid) => [{ ...passage(uid), id: 'other', text: 'Something else.' }, passage(uid)],
  })
  expect(claims.map((c) => c.source.id)).toEqual(['a1', 'b1', 'c1'])
})

test('keeps only links between known claims of different papers, once for each pair', async () => {
  const pair = (from: number, to: number) => ({ from, to })
  const { links, themes } = await review((uid) => answers(uid === 'a' ? [claim(uid), other(uid)] : [claim(uid)]), {
    pairs: [pair(1, 3), pair(3, 1), pair(1, 2), pair(1, 99), 'nonsense', pair(2, 4)],
    themes: [{ title: 'Falls', claims: [1, 3, 99] }, { title: 'One paper', claims: [1, 2] }],
  })
  expect(links.map((l) => [l.from, l.to, l.kind])).toEqual([[1, 3, 'supports'], [2, 4, 'conditions']])
  expect(themes).toEqual([{ title: 'Falls', claims: [1, 3] }])
})

test('code decides the kind of a link from what the passages show, and drops what they do not', async () => {
  const kindFor = async (more: object) => {
    const { links, unconfirmed } = await review((uid) => answers([claim(uid)]), { themes: [], pairs: [{ from: 1, to: 2 }] }, {}, { checks: [check(1, more)] })
    expect(links.length + unconfirmed).toBe(1)
    return links[0]?.kind
  }
  expect(await kindFor({})).toBe('supports')
  expect(await kindFor({ same_effect: false })).toBe('contradicts')
  expect(await kindFor({ same_effect: false, comparable: false })).toBe('conditions')
  expect(await kindFor({ same_change: false })).toBeUndefined()
  expect(await kindFor({ second: { ...shown, measured: false } })).toBeUndefined()
  expect(await kindFor({ pair: 7 })).toBeUndefined()
})

test('names a paper that could not be read, and one without claims', async () => {
  const { failed, silent, claims } = await review((uid) => (uid === 'a' ? 'broken' : answers(uid === 'b' ? [] : [claim(uid)])))
  expect(failed.map((p) => p.uid)).toEqual(['a'])
  expect(silent.map((p) => p.uid)).toEqual(['b'])
  expect(claims).toHaveLength(1)
})

test('fails when no paper could be read', async () => {
  await expect(review(() => 'broken')).rejects.toThrow(LLMError)
})

test('goes on without links, without a second reading and without the table row of a paper', async () => {
  let reading = 0
  const { claims, themes, links, failed, facts } = await review((uid) => (uid === 'a' && ++reading > 1 ? 'broken' : answers([claim(uid)])), { themes: 'x' })
  expect([claims.length, links, failed, facts.size]).toEqual([3, [], [], 0])
  expect(themes).toEqual([{ title: 'more passages?', claims: [1, 2, 3] }])
})

test('describes a paper only with real quotes and their numbers', async () => {
  const cell = (text: string, quote = 'the accuracy falls by five points') => ({ text, quote })
  const { facts } = await withoutSteps(reviewPapers({
    topic: 't', questions: ['q', 'r'], papers: papers.slice(0, 1), openPaper: async (uid) => [passage(uid)],
    generate: async (name) => ({ text: JSON.stringify(name === 'describe-paper' ? { method: cell('Counts falls'), tested_on: cell('Tested on 99 tasks'), limitations: cell('Slow', 'made up by the model') } : answers([])), cost: 0 }),
  }))
  expect(facts.get('a')).toEqual({ method: { text: 'Counts falls', source: passage('a') }, tested_on: null, limitations: null })
})

test('a paper without passages is not read and counts as failed', async () => {
  const { failed, claims, cost } = await review((uid) => answers([claim(uid)]), undefined, { openPaper: async (uid) => (uid === 'a' ? [] : [passage(uid)]) })
  expect(failed.map((p) => p.uid)).toEqual(['a'])
  expect(claims).toHaveLength(2)
  expect(cost).toBeCloseTo(0.005)
})

test('does not ask for links when fewer than two papers have a claim', async () => {
  const names: string[] = []
  await withoutSteps(reviewPapers({ topic: 't', questions: ['q', 'r'], papers, openPaper: async (uid) => [passage(uid)], generate: async (name) => { if (name !== 'describe-paper') names.push(name); return { text: JSON.stringify(answers([])), cost: 0 } } }))
  expect(names).toEqual(Array(6).fill('read-for-review'))
})

test('shows each paper as it is read, and then the links', async () => {
  const steps: ReviewStep[] = []
  const run = reviewPapers({
    topic: 't', questions: ['q', 'r'], papers, language: 'Indonesian', openPaper: async (uid) => (uid === 'c' ? [] : [passage(uid)]),
    generate: async (name, _system, user) => {
      if (name !== 'read-for-review' && name !== 'describe-paper') expect(user).toContain('in Indonesian.')
      const reply = name === 'read-for-review' ? answers([claim(/paper="(\w)"/.exec(user)![1]!)]) : name === 'link-claims' ? { themes: [], pairs: [{ from: 1, to: 2 }] } : agree
      return { text: JSON.stringify(reply), cost: 0 }
    },
  })
  for (let next = await run.next(); !next.done; next = await run.next()) steps.push(next.value)
  expect(steps[0]).toEqual({ type: 'calls', calls: papers.map((p) => ({ id: p.uid, tool: 'read_for_review', input: p.title })) })
  const results = steps.flatMap((s) => (s.type === 'results' ? s.results : []))
  expect(results.map((r) => [r.id, r.found, r.error]).sort()).toEqual([['a', 1, undefined], ['b', 1, undefined], ['c', 0, 'No passages were found in this paper.'], ['link', 1, undefined]])
})
