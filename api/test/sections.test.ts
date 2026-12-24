import { expect, test } from 'bun:test'
import { type PageItem, findBlocks } from '../src/sections'

const line = (str: string, options: Partial<PageItem> = {}): PageItem => ({
  str, hasEOL: true, transform: [10, 0, 0, 10, 0, 0], font: 'Times-Roman', ...options,
})
const bold = (str: string, options: Partial<PageItem> = {}) => line(str, { font: 'Times-Bold', ...options })
const body = line('Plain words that are longer than all of the headings on this page together, so they set the body style.')

test('splits a page at its headings and keeps title and authors apart from the abstract', () => {
  const blocks = findBlocks([[bold('A Great Paper'), line('Jane Doe'), bold('Abstract'), body, bold('1 Introduction'), body]])
  expect(blocks.map((b) => [b.section, b.page, b.text.split('\n')[0]])).toEqual([
    ['Title and authors', 1, 'A Great Paper'],
    ['Abstract', 1, 'Abstract'],
    ['1 Introduction', 1, '1 Introduction'],
  ])
})

test('a section goes on over the page, and a subsection names its parents', () => {
  const blocks = findBlocks([[bold('3 Methods'), body, bold('3.1 Workflow'), body], [body, bold('4 Results'), body]])
  expect(blocks.map((b) => [b.section, b.page])).toEqual([
    ['3 Methods', 1], ['3 Methods › 3.1 Workflow', 1], ['3 Methods › 3.1 Workflow', 2], ['4 Results', 2],
  ])
})

test('a heading right under another heading does not leave a block with only a heading', () => {
  const blocks = findBlocks([[bold('4 Results'), bold('4.1 Accuracy'), body]])
  expect(blocks.map((b) => [b.section, b.text.startsWith('4 Results\n4.1 Accuracy')])).toEqual([['4 Results › 4.1 Accuracy', true]])
})

test('a heading may be larger instead of bold, and may be split into parts', () => {
  const big = (str: string, hasEOL: boolean) => line(str, { hasEOL, transform: [12, 0, 0, 12, 0, 0] })
  expect(findBlocks([[big('2', false), big(' ', false), big('Method', true), body]]).map((b) => b.section)).toEqual(['2 Method'])
})

test('numbered or bold text that is not a heading does not split', () => {
  const blocks = findBlocks([[bold('1 Introduction'), body, line('2 Apples were eaten'), bold('Important words'), body]])
  expect(blocks.map((b) => b.section)).toEqual(['1 Introduction'])
})

test('leaves out the arXiv stamp but no other sideways text, and no headings means no section names', () => {
  const stamp = line('arXiv:2005.11401', { transform: [0, 20, -20, 0, 0, 0] })
  const axis = line('Success rate', { transform: [0, 8, -8, 0, 0, 0] })
  expect(findBlocks([[stamp, body], [], [axis, body]])).toEqual([
    { section: null, page: 1, text: `${body.str}\n` },
    { section: null, page: 3, text: `Success rate\n${body.str}\n` },
  ])
})

test('finds headings in small caps, also when they are as small as the body', () => {
  const caps = (size: number, ...parts: string[]) => parts.map((str, i) => {
    const small = i > 0 && str.length > 1
    return line(str, { hasEOL: i === parts.length - 1, transform: [0, 0, 0, small ? size * 0.8 : size, 0, 0] })
  })
  const blocks = findBlocks([[...caps(12, '3', ' ', 'T', 'HE', ' ', 'M', 'ETHOD'), body, ...caps(10, '3.1', ' ', 'G', 'RAPH'), body]])
  expect(blocks.map((b) => b.section)).toEqual(['3 The Method', '3 The Method › 3.1 Graph'])
})

test('a table row with small capitals is not a heading', () => {
  const small = (str: string, hasEOL = false) => line(str, { hasEOL, transform: [8, 0, 0, 8, 0, 0] })
  const blocks = findBlocks([[bold('1 Introduction'), body, line('7 ', { hasEOL: false }), small('BLEU'), line(' of the best model', { hasEOL: true }), body]])
  expect(blocks.map((b) => b.section)).toEqual(['1 Introduction'])
})
