import { expect, test } from 'bun:test'
import { type Question, scoreQuestion, summarize } from './score'

const question: Question = {
  id: 'q', paper: 'A', language: 'en', question: '?', answer: '!',
  evidence: [{ page: 4, quote: 'took 281 minutes' }],
}
const hit = { paper: 'A', page: 4, text: 'Indexing took 281\nmin-utes in total' }
const miss = { paper: 'A', page: 4, text: 'something else' }

test('finds evidence despite line breaks and hyphenation', () => {
  expect(scoreQuestion(question, [miss, hit], 5).rank).toBe(2)
})

test('ignores the right text from the wrong paper and hits beyond k', () => {
  expect(scoreQuestion(question, [{ ...hit, paper: 'B' }], 5).rank).toBeNull()
  expect(scoreQuestion(question, [miss, hit], 1).rank).toBeNull()
})

test('a question that needs several facts is found only when all of them are', () => {
  const quote = 'took 281 minutes'
  const both: Question = { ...question, paper: null, evidence: [{ paper: 'A', page: 4, quote }, { paper: 'B', page: 1, quote: 'took 9 hours' }] }
  const other = { paper: 'B', page: 1, text: 'It took 9 hours.' }
  expect(scoreQuestion(both, [hit, miss, miss], 5).rank).toBeNull()
  expect(scoreQuestion(both, [hit, miss, other], 5).rank).toBe(3)
  const samePaper: Question = { ...question, evidence: [{ page: 4, quote, fact: 1 }, { page: 5, quote: 'something else', fact: 2 }] }
  expect(scoreQuestion(samePaper, [hit], 5).rank).toBeNull()
  expect(scoreQuestion(samePaper, [hit, { ...miss, page: 5 }], 5).rank).toBe(2)
})

test('counts a wrong page separately from a found source', () => {
  const s = summarize([question], { q: [{ ...hit, page: 3 }] })
  expect([s.found, s.exactPage]).toEqual([1, 0])
})

test('fails loudly when a question was not run', () => {
  expect(() => summarize([question], {})).toThrow('q')
})
