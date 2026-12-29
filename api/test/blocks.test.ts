import { expect, test } from 'bun:test'
import { isByHand, joinSources, replaceBlocks, toBlocks } from '../src/blocks'

const texts = (content: string) => toBlocks(content).map((b) => b.text)

test('splits a text into paragraphs, headings, tables and list items', () => {
  expect(texts('## Title\nFirst line\nsecond line\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n1. One\n   - inside\n\n   more of one\n2. Two\n\n')).toEqual([
    '## Title', 'First line\nsecond line', '| a | b |\n|---|---|\n| 1 | 2 |', '1. One\n   - inside\n\n   more of one', '2. Two',
  ])
  expect(texts('```\n- code\n\n# code\n```\n\n**Bold** text')).toEqual(['```\n- code\n\n# code\n```', '**Bold** text'])
  expect(texts(' \n\n')).toEqual([])
})

test('replaces blocks and keeps a list and its neighbours apart', () => {
  const content = 'Intro\n\n1. One\n2. Two\n3. Three\n\nEnd'
  expect(replaceBlocks(content, 2, 2, '2. New')).toBe('Intro\n\n1. One\n2. New\n3. Three\n\nEnd')
  // Right after a list item, a plain line would become a part of that item.
  expect(replaceBlocks(content, 2, 2, 'Plain')).toBe('Intro\n\n1. One\n\nPlain\n\n3. Three\n\nEnd')
  expect(replaceBlocks(content, 0, 3, 'All new')).toBe('All new\n\nEnd')
  expect(replaceBlocks(content, 4, 4, '')).toBe('Intro\n\n1. One\n2. Two\n3. Three')
})

test('a block that the app did not write counts as written by hand, until it is changed back', () => {
  const checked = texts('One [1]\n\nTwo [2]')
  expect(texts('One [1]\n\nTwo, I think [2]').map((t) => isByHand(t, checked))).toEqual([false, true])
  expect(texts('Two [2]\n\nOne [1]').map((t) => isByHand(t, checked))).toEqual([false, false])
})

test('puts two texts under one list of sources, and drops a number without a source', () => {
  const source = (number: number, chunk_uid: string) => ({ number, chunk_uid, title: 'P', text: 't' })
  const joined = joinSources([source(1, 'a'), source(2, 'b')], [source(1, 'b'), source(2, 'c')])
  expect(joined.sources.map((s) => [s.number, s.chunk_uid])).toEqual([[1, 'a'], [2, 'b'], [3, 'c']])
  expect(joined.renumber('Both [1, 2], c [2], typed [9] and a [1](https://x.example)')).toBe('Both [2, 3], c [3], typed and a [1](https://x.example)')
})
