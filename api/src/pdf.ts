import { extractText, getDocumentProxy } from 'unpdf'

export interface TextChunk {
  index: number
  page: number
  text: string
}

export interface TextItem {
  str: string
  /** pdf.js text matrix: [scaleX, skewY, skewX, scaleY, x, y] */
  transform: number[]
}

// The title is the largest horizontal text. arXiv prints a larger stamp sideways.
export function findTitle(items: TextItem[]): string {
  const size = (item: TextItem) => (item.transform[1] === 0 ? Math.round(item.transform[3] ?? 0) : 0)
  const visible = items.filter((item) => item.str.trim())
  const largest = Math.max(0, ...visible.map(size))
  if (largest === 0) return ''
  return visible.filter((item) => size(item) === largest).map((item) => item.str.trim()).join(' ').slice(0, 300)
}

export function findAbstract(pages: string[]): string {
  const text = pages.slice(0, 2).join(' ').replace(/\s+/g, ' ')
  return text.match(/\babstract\b[\s.:\u2014-]*(.{100,3000}?)\s(?:1|I)?\.?\s*introduction\b/i)?.[1]?.trim() ?? ''
}

export async function readPaper(pdf: Uint8Array) {
  // pdf.js takes ownership of the buffer, so give it a copy.
  const document = await getDocumentProxy(pdf.slice())
  try {
    const { text } = await extractText(document, { mergePages: false })
    // Postgres cannot store the NUL characters some PDFs contain.
    const pages = text.map((page) => page.replaceAll('\0', ''))
    const firstPage = await (await document.getPage(1)).getTextContent()
    const title = findTitle(firstPage.items.filter((item): item is typeof item & TextItem => 'str' in item))
    return { title: title.replaceAll('\0', ''), abstract: findAbstract(pages), pages }
  } finally {
    await document.loadingTask.destroy()
  }
}

const REFERENCE_MARKS = /arxiv|proceedings|https?:\/\/|\bdoi\b|\bpages? \d|\bpp\.|(?:19|20)\d\d[a-z]?\)?\./gi

// Bibliography entries match many questions by topic but never answer them.
// On the sample papers they score 0.06 or more, and text full of citations stays below 0.04.
function isBibliography(words: string[]): boolean {
  const marks = words.join(' ').match(REFERENCE_MARKS)?.length ?? 0
  return marks / words.length > 0.05
}

// A chunk never crosses a page, so its page number is always where its text is.
export function chunkPages(pages: string[], size = 150, overlap = 50): TextChunk[] {
  const chunks: TextChunk[] = []
  for (const [pageIndex, pageText] of pages.entries()) {
    const words = pageText.split(/\s+/).filter(Boolean)
    for (let start = 0; start < words.length; start += size - overlap) {
      const slice = words.slice(start, start + size)
      if (!isBibliography(slice)) {
        chunks.push({ index: chunks.length, page: pageIndex + 1, text: slice.join(' ') })
      }
      if (start + size >= words.length) break
    }
  }
  return chunks
}
