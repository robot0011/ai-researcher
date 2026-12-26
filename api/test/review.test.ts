import { expect, test } from 'bun:test'
import type { FoundSource } from '../src/agent'
import { LLMError } from '../src/llm'
import { type ReviewOptions, reviewPapers } from '../src/review'

const papers = ['a', 'b', 'c'].map((uid) => ({ uid, title: `Paper ${uid}` }))
const passage = (uid: string): FoundSource => ({ id: `${uid}1`, paperUid: uid, title: uid, page: 3, text: `In paper ${uid} the accuracy falls by five points.` })
const claim = (uid: string, more = {}) => ({ claim: `Accuracy falls in ${uid}`, conditions: 'ten passages', quote: `In paper ${uid} the accuracy falls`, ...more })

const shown = { change: 'more passages', effect: 'accuracy falls', measured: true }
const check = (pair: number, more = {}) => ({ pair, first: shown, second: shown, same_change: true, same_effect: true, comparable: true, why: 'Checked.', ...more })
const agree = { checks: [check(1), check(2, { same_effect: false, comparable: false })] }
const review = (read: (uid: string) => unknown, link: unknown = { themes: [], pairs: [] }, options: Partial<ReviewOptions> = {}, checks: unknown = agree) => reviewPapers({
  topic: 'when retrieval hurts', papers,
  openPaper: async (uid) => [passage(uid)],
  generate: async (name, _system, user) => {
    const reply = name === 'read-for-review' ? read(/paper="(\w)"/.exec(user)?.[1] ?? '') : name === 'check-links' ? checks : link
    return { text: typeof reply === 'string' ? reply : JSON.stringify(reply), cost: 0.001 }
  },
  ...options,
})

test('every paper is read on its own, and claims keep their paper, page and conditions', async () => {
  const { claims, cost, failed } = await review((uid) => ({ claims: [claim(uid)] }))
  expect(claims.map((c) => [c.id, c.paper.uid, c.source.id, c.conditions])).toEqual([[1, 'a', 'a1', 'ten passages'], [2, 'b', 'b1', 'ten passages'], [3, 'c', 'c1', 'ten passages']])
  expect(failed).toEqual([])
  expect(cost).toBeCloseTo(0.004)
})

test('a claim whose quote is not in the passages is dropped and counted', async () => {
  const { claims, dropped } = await review((uid) => ({ claims: [claim(uid, uid === 'b' ? { quote: 'Accuracy rises by fifty points' } : {}), claim(uid, { quote: 'the' })] }))
  expect(claims.map((c) => c.paper.uid)).toEqual(['a', 'c'])
  expect(dropped).toBe(4)
})

test('the passage that holds the quote is the evidence', async () => {
  const { claims } = await review((uid) => ({ claims: [claim(uid)] }), undefined, {
    openPaper: async (uid) => [{ ...passage(uid), id: 'other', text: 'Something else.' }, passage(uid)],
  })
  expect(claims.map((c) => c.source.id)).toEqual(['a1', 'b1', 'c1'])
})

test('keeps only links between known claims of different papers, once for each pair', async () => {
  const pair = (from: number, to: number) => ({ from, to })
  const { links, themes } = await review((uid) => ({ claims: uid === 'a' ? [claim(uid), claim(uid)] : [claim(uid)] }), {
    pairs: [pair(1, 3), pair(3, 1), pair(1, 2), pair(1, 99), 'nonsense', pair(2, 4)],
    themes: [{ title: 'Falls', claims: [1, 3, 99] }, { title: 'One paper', claims: [1, 2] }],
  })
  expect(links.map((l) => [l.from, l.to, l.kind])).toEqual([[1, 3, 'supports'], [2, 4, 'conditions']])
  expect(themes).toEqual([{ title: 'Falls', claims: [1, 3] }])
})

test('code decides the kind of a link from what the passages show, and drops what they do not', async () => {
  const kindFor = async (more: object) => {
    const { links, unconfirmed } = await review((uid) => ({ claims: [claim(uid)] }), { themes: [], pairs: [{ from: 1, to: 2 }] }, {}, { checks: [check(1, more)] })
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
  const { failed, silent, claims } = await review((uid) => (uid === 'a' ? 'broken' : { claims: uid === 'b' ? [] : [claim(uid)] }))
  expect(failed.map((p) => p.uid)).toEqual(['a'])
  expect(silent.map((p) => p.uid)).toEqual(['b'])
  expect(claims).toHaveLength(1)
})

test('fails when no paper could be read, or the links are unreadable', async () => {
  expect(review(() => 'broken')).rejects.toThrow(LLMError)
  expect(review((uid) => ({ claims: [claim(uid)] }), { themes: 'x' })).rejects.toThrow(LLMError)
})

test('does not ask for links when fewer than two papers have a claim', async () => {
  const names: string[] = []
  await reviewPapers({ topic: 't', papers, openPaper: async (uid) => [passage(uid)], generate: async (name) => { names.push(name); return { text: '{"claims": []}', cost: 0 } } })
  expect(names).toEqual(Array(3).fill('read-for-review'))
})
