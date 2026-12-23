import { expect, test } from 'bun:test'
import { chunkPages } from '../src/pdf'

const words = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => `${prefix}${i}`).join(' ')

test('chunks stay on one page and cite it', () => {
  const chunks = chunkPages([words('a', 300), '', words('c', 10)], 250, 50)
  expect(chunks.map((c) => [c.index, c.page, c.text.split(' ')[0]])).toEqual([[0, 1, 'a0'], [1, 1, 'a200'], [2, 3, 'c0']])
})

test('no word is lost and no chunk only repeats the overlap', () => {
  const chunks = chunkPages([words('a', 450)], 250, 50)
  expect(chunks).toHaveLength(2)
  expect(new Set(chunks.flatMap((c) => c.text.split(' '))).size).toBe(450)
})

test('skips the bibliography but keeps the appendix after it', () => {
  const reference = 'Smith, J. and Doe, A. Some title. arXiv preprint arXiv:2004.07159, 2020. '
  const chunks = chunkPages([reference.repeat(20), `Appendix ${words('b', 40)}`])
  expect(chunks.map((c) => c.page)).toEqual([2])
})

test('keeps related work that cites heavily', () => {
  const sentence = 'Graph methods help retrieval (Edge et al., 2023; Melnyk et al., 2022), and later systems extend this idea to larger collections of text. '
  expect(chunkPages([sentence.repeat(5)])).toHaveLength(1)
})
