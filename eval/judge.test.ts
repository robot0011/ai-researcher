import { expect, test } from 'bun:test'
import { type Judged, agreement, citesEvidence, parseVerdict, summarize } from './judge'
import type { Question } from './score'

const question: Question = {
  id: 'q', paper: null, language: 'en', question: '?', answer: '!',
  evidence: [
    { paper: 'A', page: 1, quote: 'first fact' },
    { paper: 'A', page: 2, quote: 'same fact again' },
    { paper: 'B', page: 3, quote: 'second fact' },
  ],
}
const source = (paper: string, text: string) => ({ paper, page: 1, text })

test('citations must cover every paper the answer needs, by any of its passages', () => {
  expect(citesEvidence(question, [source('A', 'the same fact again'), source('B', 'a second fact')])).toBe(true)
  expect(citesEvidence(question, [source('A', 'the first fact')])).toBe(false)
  expect(citesEvidence(question, [source('B', 'first fact'), source('B', 'second fact')])).toBe(false)
})

test('a question without an answer in the papers has no citation score', () => {
  expect(citesEvidence({ ...question, evidence: [] }, [])).toBeNull()
})

test('refuses a verdict it does not know', () => {
  expect(parseVerdict('{"reason":"matches","verdict":"correct"}')).toEqual({ reason: 'matches', verdict: 'correct' })
  expect(() => parseVerdict('{"reason":"x","verdict":"maybe"}')).toThrow('maybe')
  expect(() => parseVerdict('fine')).toThrow()
})

const row = (over: Partial<Judged>): Judged => ({
  key: 'q|agent', id: 'q', mode: 'agent', content: 'a', sources: [], cost: 0.001, seconds: 2,
  verdict: 'correct', reason: '', cites: true, ...over,
})

test('failed answers stay in the total instead of disappearing', () => {
  const [s] = summarize([row({}), row({ verdict: 'failed', cites: false, content: '', error: 'timeout' }), row({ verdict: 'partial', cites: null })])
  expect(s).toMatchObject({ mode: 'agent', answers: 3, correct: 1, partial: 1, wrong: 0, failed: 1, cited: 1, citable: 2 })
})

test('agreement compares only graded answers and lists the differences', () => {
  const rows = [row({ key: 'a' }), row({ key: 'b', verdict: 'partial' }), row({ key: 'c' })]
  expect(agreement(rows, { a: 'correct', b: 'wrong' })).toEqual({
    graded: 2, same: 1, differences: [{ key: 'b', human: 'wrong', judge: 'partial' }],
  })
  expect(() => agreement(rows, { gone: 'correct' })).toThrow('gone')
})
