import { expect, test } from 'bun:test'
import { buildArxivQuery, parseArxiv } from '../src/arxiv'

test('reads entries and decodes entities', () => {
  const feed = `<feed><title>arXiv Query</title><entry><id>http://arxiv.org/abs/2501.15067v1</id><title>R&amp;D for
    &lt;RAG&gt;</title><summary> First
  line. </summary><published>2025-01-25T04:18:08Z</published></entry></feed>`
  expect(parseArxiv(feed)).toEqual([{ id: '2501.15067v1', url: 'https://arxiv.org/abs/2501.15067v1', title: 'R&D for <RAG>', summary: 'First line.', year: '2025' }])
  expect(parseArxiv('<feed></feed>')).toEqual([])
})

test('sends only a few plain words', () => {
  expect(buildArxivQuery('graph-based "retrieval" (survey)')).toBe('all:graph AND all:based AND all:retrieval AND all:survey')
  expect(buildArxivQuery('a b c d e f g h i j k').split(' AND ')).toHaveLength(8)
})
