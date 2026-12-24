import { expect, test } from 'bun:test'
import { pageOf, splitByUse } from '../src/citations.ts'

const source = (number: number) => ({ number, chunk_uid: `c${number}`, text: '' })
const numbers = (content: string) => {
  const { cited, unused } = splitByUse(content, [1, 2, 3, 4].map(source))
  return [cited.map((c) => c.number), unused.map((c) => c.number)]
}

test('separates the sources an answer cites from those it only read', () => {
  expect(numbers('One [3]. Two [1, 3].')).toEqual([[1, 3], [2, 4]])
  expect(numbers('Not in the papers.')).toEqual([[], [1, 2, 3, 4]])
  expect(numbers('A number no source has [9], and a year [2020].')).toEqual([[], [1, 2, 3, 4]])
})

test('names the site of a source outside the library', () => {
  expect(pageOf({ ...source(1), url: 'https://arxiv.org/abs/1' })).toBe('arXiv')
  expect(pageOf({ ...source(1), url: 'https://www.ros.org/about' })).toBe('ros.org')
  expect(pageOf({ ...source(1), page_number: 3 })).toBe('p. 3')
})
