export interface PageItem {
  str: string
  hasEOL: boolean
  /** pdf.js text matrix: [scaleX, skewY, skewX, scaleY, x, y] */
  transform: number[]
  font: string
}

/** Text of one section on one page. */
export interface Block {
  /** The heading after its parents, such as "3 Methods › 3.1 Workflow". Null when the paper has no headings we know. */
  section: string | null
  page: number
  text: string
}

export const FRONT_MATTER = 'Title and authors'
const SEPARATOR = ' › '

const NUMBERED = /^((?:\d{1,2}|[A-Z])(?:\.\d{1,2}){0,3})\.?\s+\p{L}/u
const NAMED = /^(abstract|references|bibliography|acknowledge?ments?|appendix|appendices|conclusions?|limitations|broader impact)\b.{0,40}$/i
const BOLD = /bold|medi|black|heavy|cmbx/i

export const sizeOf = (item: PageItem) => Math.round(Math.hypot(item.transform[2] ?? 0, item.transform[3] ?? 0) * 10) / 10
const isCapitals = (text: string) => /\p{Lu}/u.test(text) && !/\p{Ll}/u.test(text)

/** Small caps are capitals at about 80% of the size of the letters next to them. They stand for lowercase letters. */
export const isSmallCaps = (item: PageItem, size: number) =>
  isCapitals(item.str) && sizeOf(item) > size * 0.75 && sizeOf(item) < size * 0.87

/** Lowercase, and without the gaps that pdf.js reports between letters that are set apart, as in "C T". */
export const readSmallCaps = (text: string) => (/^\p{Lu}(?: \p{Lu})+$/u.test(text) ? text.replaceAll(' ', '') : text).toLowerCase()

const isUpright = (item: PageItem) => (item.transform[1] ?? 0) === 0
const isArxivStamp = (item: PageItem) => !isUpright(item) && item.str.startsWith('arXiv:')

/** The font size most letters have. */
function bodySize(pages: PageItem[][]): number {
  const letters = new Map<number, number>()
  for (const item of pages.flat()) letters.set(sizeOf(item), (letters.get(sizeOf(item)) ?? 0) + item.str.trim().length)
  return [...letters].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0
}

function toLines(items: PageItem[]): PageItem[][] {
  const lines: PageItem[][] = [[]]
  for (const item of items) {
    lines.at(-1)?.push(item)
    if (item.hasEOL) lines.push([])
  }
  return lines.filter((line) => line.length > 0)
}

const lineText = (line: PageItem[]) => line.map((item) => item.str).join('')

// A heading is a short line that is bold or larger than the body, and has a number or a well-known name.
function readHeading(line: PageItem[], body: number, isFirst: boolean): string | null {
  const visible = line.filter((item) => item.str.trim())
  const size = Math.max(0, ...visible.map(sizeOf))
  const inSmallCaps = isCapitals(lineText(line)) && visible.some((item) => isSmallCaps(item, size))
  const title = (inSmallCaps
    ? line.map((item) => (isSmallCaps(item, size) ? readSmallCaps(item.str) : item.str)).join('')
    : visible.map((item) => item.str.trim()).join(' ')).replace(/\s+/g, ' ').trim()
  if (title.length > 100 || !(NUMBERED.test(title) || NAMED.test(title))) return null
  if (isFirst && /^[A-Z]\.?\s/.test(title)) return null // "A Great Paper" is a title. Appendix A comes later.
  const stands = visible.every((item) => isUpright(item) && (inSmallCaps
    ? size >= body
    : sizeOf(item) >= body && (BOLD.test(item.font) || sizeOf(item) > body * 1.1)))
  return stands ? title : null
}

export function findBlocks(pages: PageItem[][]): Block[] {
  const body = bodySize(pages)
  const blocks: Block[] = []
  const parents: { number: string; title: string }[] = []
  let section: string | null = null

  for (const [index, items] of pages.entries()) {
    let block: Block = { section, page: index + 1, text: '' }
    let onlyHeadings = true
    const finish = () => {
      if (block.text.trim()) blocks.push(block)
    }
    for (const line of toLines(items.filter((item) => !isArxivStamp(item)))) {
      const heading = readHeading(line, body, section === null)
      if (heading) {
        const number = heading.match(NUMBERED)?.[1] ?? ''
        while (parents.length > 0 && !(number && number.startsWith(`${parents.at(-1)?.number}.`))) parents.pop()
        parents.push({ number, title: heading })
        section = parents.map((p) => p.title).join(SEPARATOR)
        if (onlyHeadings) block.section = section
        else {
          finish()
          block = { section, page: index + 1, text: '' }
          onlyHeadings = true
        }
      } else if (lineText(line).trim()) onlyHeadings = false
      block.text += `${lineText(line)}\n`
    }
    finish()
  }

  if (section === null) return blocks
  return blocks.map((b) => (b.section === null ? { ...b, section: FRONT_MATTER } : b))
}
