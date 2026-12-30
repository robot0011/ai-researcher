import { expect, test } from 'bun:test'
import { chunkBlocks, findTitle } from '../src/pdf'

const words = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => `${prefix}${i}`).join(' ')
const sentences = (count: number) => Array.from({ length: count }, (_, i) => `Sentence ${i} ${words('w', 8)}.`).join(' ')
const block = (text: string, page = 1, section: string | null = null) => ({ text, page, section })

test('a chunk stays in one block and keeps its page and section', () => {
  const chunks = chunkBlocks([block(words('a', 30), 1, 'Abstract'), block('', 2), block(words('c', 10), 3, '1 Introduction')])
  expect(chunks.map((c) => [c.index, c.page, c.section, c.text.split(' ').length])).toEqual([[0, 1, 'Abstract', 30], [1, 3, '1 Introduction', 10]])
})

test('chunks start and end at sentences, and the next one repeats whole sentences', () => {
  const chunks = chunkBlocks([block(sentences(20))], 55, 25)
  expect(chunks.length).toBeGreaterThan(1)
  for (const c of chunks) expect(c.text).toMatch(/^Sentence .*\.$/)
  expect(chunks.map((c) => c.text.match(/Sentence \d+/g)?.map((s) => Number(s.slice(9)))).slice(0, 2)).toEqual([[0, 1, 2, 3, 4], [3, 4, 5, 6, 7]])
})

test('does not take an abbreviation for the end of a sentence', () => {
  const chunks = chunkBlocks([block(`Lewis et al. (2020) show this in Fig. 2 and e.g. Table 3 of J. Smith today. Next ${words('b', 10)}`)], 18, 0)
  expect(chunks.map((c) => c.text.split(' ').at(-1))).toEqual(['today.', 'b9'])
})

test('cuts a sentence that is too long, and loses no word', () => {
  const chunks = chunkBlocks([block(words('a', 450))], 250, 50)
  expect(chunks.every((c) => c.text.split(' ').length <= 250)).toBe(true)
  expect(new Set(chunks.flatMap((c) => c.text.split(' '))).size).toBe(450)
})

const reference = 'Smith, J. and Doe, A. Some title. arXiv preprint arXiv:2004.07159, 2020. '

test('skips the bibliography, with or without a section name, but keeps the appendix after it', () => {
  for (const section of [null, 'References']) {
    const chunks = chunkBlocks([block(reference.repeat(20), 1, section), block(`Appendix ${words('b', 40)}`, 2, section)])
    expect(chunks.map((c) => c.page)).toEqual([2])
  }
})

test('keeps related work that cites heavily, and any text in a named section', () => {
  const sentence = 'Graph methods help retrieval (Edge et al., 2023; Melnyk et al., 2022), and later systems extend this idea to larger collections of text. '
  expect(chunkBlocks([block(sentence.repeat(5))])).toHaveLength(1)
  expect(chunkBlocks([block(reference, 1, 'Title and authors')])).toHaveLength(1)
})

const piece = (str: string, size: number, y = 700) => ({ str, hasEOL: false, transform: [size, 0, 0, size, 0, y], font: 'Times' })

test('reads a title in small caps as normal words', () => {
  expect(findTitle([
    piece('L', 17.2), piece('IGHT', 13.8), piece('RAG: S', 17.2), piece('IMPLE AND', 13.8), piece(' ', 17.2), piece('F', 17.2), piece('AST', 13.8),
    piece('R', 17.2, 680), piece('ETRIEVAL', 13.8, 680), piece('JANE DOE', 13.8, 650), piece('Plain words.', 10, 600),
  ])).toBe('LightRAG: Simple and Fast Retrieval')
})

test('closes the gaps in letters that are set apart', () => {
  expect(findTitle([piece('R', 17), piece('E', 13.6), piece('A', 17), piece('C T', 13.6), piece(' : A', 17), piece('GENTS', 13.6)])).toBe('ReAct: Agents')
})

test('a large first letter of the text is not the title', () => {
  expect(findTitle([piece('Robots That', 24), piece('See: A Survey', 24, 680), piece('R', 40, 500), piece('OBOTIC manipulation', 10, 500)])).toBe('Robots That See: A Survey')
  expect(findTitle([piece('R2', 24), piece('Jane Doe', 12, 650)])).toBe('R2')
})

test('joins the lines of an ordinary title', () => {
  expect(findTitle([piece('A Dataset for', 14), piece('Question Answering', 14, 680), piece('Jane Doe', 12, 650)])).toBe('A Dataset for Question Answering')
})
