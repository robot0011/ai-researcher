import { getDocumentProxy } from 'unpdf'
import type { PDFPageProxy } from 'unpdf/pdfjs'
import { type Block, type PageItem, findBlocks, isSmallCaps, readSmallCaps } from './sections'

export interface TextChunk {
  index: number
  page: number
  section: string | null
  text: string
}

// The title is the largest horizontal text. arXiv prints a larger stamp sideways, and some journals a larger first letter of the text.
export function findTitle(items: PageItem[]): string {
  const size = (item: PageItem) => (item.transform[1] === 0 ? (item.transform[3] ?? 0) : 0)
  const largest = Math.max(0, ...items.filter((item) => item.str.trim()).map(size))
  if (largest === 0) return ''
  const isLarge = (item: PageItem) => item.str.trim() !== '' && Math.round(size(item)) === Math.round(largest)
  const lines = new Set(items.filter(isLarge).map((item) => item.transform[5]))
  let line: number | undefined
  let title = ''
  for (const item of items) {
    const small = isSmallCaps(item, largest)
    if (!lines.has(item.transform[5]) || !(isLarge(item) || small || !item.str.trim())) continue
    title += `${line === item.transform[5] ? '' : ' '}${small ? readSmallCaps(item.str) : item.str}`
    line = item.transform[5]
  }
  const found = title.replace(/\s+/g, ' ').replaceAll(' :', ':').trim().slice(0, 300)
  return found.length > 1 ? found : findTitle(items.filter((item) => !isLarge(item))) || found
}

export function findAbstract(pages: string[]): string {
  const text = pages.slice(0, 2).join(' ').replace(/\s+/g, ' ')
  return text.match(/\babstract\b[\s.:\u2014-]*(.{100,3000}?)\s(?:1|I)?\.?\s*introduction\b/i)?.[1]?.trim() ?? ''
}

export async function readPaper(pdf: Uint8Array) {
  // pdf.js takes ownership of the buffer, so give it a copy.
  const document = await getDocumentProxy(pdf.slice(), { fontExtraProperties: true })
  try {
    const pages: PageItem[][] = []
    for (let number = 1; number <= document.numPages; number++) pages.push(await readPage(await document.getPage(number)))
    const text = pages.map((items) => items.map((item) => item.str + (item.hasEOL ? '\n' : '')).join(''))
    return { title: findTitle(pages[0] ?? []), abstract: findAbstract(text), totalPages: pages.length, blocks: findBlocks(pages) }
  } finally {
    await document.loadingTask.destroy()
  }
}

async function readPage(page: PDFPageProxy): Promise<PageItem[]> {
  await page.getOperatorList() // Loads the fonts, whose names say what is bold.
  const { items } = await page.getTextContent()
  const fontName = (id: string): string => (page.commonObjs.has(id) ? (page.commonObjs.get(id)?.name ?? '') : '')
  return items.flatMap((item) => ('str' in item
    // Postgres cannot store the NUL characters some PDFs contain.
    ? [{ str: item.str.replaceAll('\0', ''), hasEOL: item.hasEOL, transform: item.transform, font: fontName(item.fontName) }]
    : []))
}

const REFERENCE_MARKS = /arxiv|proceedings|https?:\/\/|\bdoi\b|\bpages? \d|\bpp\.|(?:19|20)\d\d[a-z]?\)?\./gi

// Bibliography entries match many questions by topic but never answer them.
// On the sample papers they score 0.06 or more, and text full of citations stays below 0.04.
function isBibliography(words: string[]): boolean {
  const marks = words.join(' ').match(REFERENCE_MARKS)?.length ?? 0
  return marks / words.length > 0.05
}

const ABBREVIATION = /(?:\b(?:al|e\.g|i\.e|etc|cf|vs|resp|approx|Figs?|Eqs?|Secs?|Tabs?|Refs?|No|Dr|Prof)|\b\p{Lu})\.$/u

/** Splits text into sentences, each a list of words. */
function toSentences(text: string): string[][] {
  const sentences: string[][] = [[]]
  const words = text.split(/\s+/).filter(Boolean)
  for (const [i, word] of words.entries()) {
    sentences.at(-1)?.push(word)
    const ends = /[.!?]["'”’)\]]*$/.test(word) && !ABBREVIATION.test(word)
    if (ends && /^["'“‘(\[]*[\p{Lu}\d]/u.test(words[i + 1] ?? '')) sentences.push([])
  }
  return sentences.filter((s) => s.length > 0)
}

// A chunk never leaves its section or its page, so both are always right. It starts and ends at a sentence,
// unless one sentence is longer than a chunk, as in tables.
export function chunkBlocks(blocks: Block[], size = 150, overlap = 50): TextChunk[] {
  const chunks: TextChunk[] = []
  for (const { section, page, text } of blocks) {
    const mayBeBibliography = section === null || /^(references|bibliography)/i.test(section)
    const add = (words: string[]) => {
      if (mayBeBibliography && isBibliography(words)) return
      chunks.push({ index: chunks.length, page, section, text: words.join(' ') })
    }
    const step = size - overlap
    const sentences = toSentences(text).flatMap((sentence) => (sentence.length <= size
      ? [sentence]
      : Array.from({ length: Math.ceil(sentence.length / step) }, (_, i) => sentence.slice(i * step, (i + 1) * step))))

    let current: string[][] = []
    const count = (list: string[][]) => list.reduce((sum, s) => sum + s.length, 0)
    for (const sentence of sentences) {
      if (count(current) + sentence.length > size) {
        add(current.flat())
        while (current.length > 0 && (count(current) > overlap || count(current) + sentence.length > size)) current.shift()
      }
      current.push(sentence)
    }
    if (current.length > 0) add(current.flat())
  }
  return chunks
}
