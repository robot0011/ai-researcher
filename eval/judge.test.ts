import { expect, test } from 'bun:test'
import { type Judged, agreement, citesEvidence, gradeId, makeParts, parseGrades, summarize } from './judge'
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

test('reads one grade for each answer, and refuses anything missing, unknown or double', () => {
  expect(parseGrades('1 correct names both\r\n2 wrong\n', [1, 2])).toEqual(new Map([
    [1, { verdict: 'correct', reason: 'names both' }], [2, { verdict: 'wrong', reason: '' }],
  ]))
  expect(() => parseGrades('1 correct ok', [1, 2])).toThrow('2')
  expect(() => parseGrades('1 maybe ok', [1])).toThrow('maybe')
  expect(() => parseGrades('1 correct\n1 wrong', [1])).toThrow('1')
  expect(() => parseGrades('1 correct\n7 wrong', [1])).toThrow('7')
})

test('the grader sees equal answers once, and never the mode', () => {
  const answers = [row({}), row({ key: 'q|quick', mode: 'quick' }), row({ content: 'other' }), row({ content: '', error: 'timeout' })]
  const [part, ...more] = makeParts([question], answers, {})
  expect(more).toEqual([])
  expect(part!.ids).toHaveLength(2)
  expect(part!.text).not.toMatch(/quick|agent/)
  const known = { [gradeId(question, 'a')]: { verdict: 'correct' as const, reason: '' } }
  expect(makeParts([question], answers, known)[0]!.ids).toEqual([gradeId(question, 'other')])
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
