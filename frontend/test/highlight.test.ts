import { expect, test } from 'bun:test'
import { findPassage } from '../src/highlight.ts'

const found = (parts: string[], passage: string) => findPassage(parts, passage).map((r) => parts[r.index]!.slice(r.start, r.end))

test('marks only the passage, from the middle of one part to the middle of another', () => {
  const parts = ['Before. The cat', ' ', 'sleeps all', '', 'day. After.']
  expect(found(parts, 'The cat sleeps all day.')).toEqual(['The cat', 'sleeps all', 'day.'])
})

test('ignores how the PDF splits words, spaces and ligatures', () => {
  expect(found(['An e', 'ﬃ', 'cient  model\0'], 'efficient model')).toEqual(['e', 'ﬃ', 'cient  model'])
})

test('marks nothing when the passage is not on the page', () => {
  expect(findPassage(['The dog runs'], 'The cat sleeps')).toEqual([])
  expect(findPassage(['The dog runs'], '  ')).toEqual([])
})
