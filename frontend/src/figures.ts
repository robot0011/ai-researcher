import { citedNumbers, splitByUse } from './citations.ts'
import type { Citation } from './types.ts'

/** A piece of text on a page, measured from the top left corner. */
export interface TextPart {
  text: string
  font: string
  x: number
  y: number
  width: number
  height: number
}

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

interface Line extends TextPart {
  right: number
  bottom: number
}

export interface BodyText {
  font: string
  height: number
}

const MENTION = /\b(?:Figures?|Figs?\.?|Gambar)\s*(\d+)/gi
const CAPTION = /^(?:Figure|Fig\.?|Table)\s*\d+\s*[:.|]/i

/** Leaves out the stamp of arXiv at the left edge. */
const MARGIN = 0.065

const mentioned = (text: string) => [...text.matchAll(MENTION)].map((m) => Number(m[1]))

export interface FigureMention {
  source: Citation
  number: number
}

/** `at` is where the answer names the figure first. */
export interface NamedFigure extends FigureMention {
  at: number
}

/** The figures that the answer names, and the others that its cited passages speak of. */
export function figuresOf(answer: string, sources: Citation[]): { named: NamedFigure[]; others: FigureMention[] } {
  const cited = splitByUse(answer, sources).cited.filter((s) => s.paper_uid)
  const seen = new Set<string>()
  const isNew = ({ source, number }: FigureMention) => {
    const key = `${source.paper_uid} ${number}`
    return !seen.has(key) && Boolean(seen.add(key))
  }

  const named = [...answer.matchAll(/.+/g)].flatMap(({ 0: line, index: start }) => [...line.matchAll(MENTION)].flatMap((mention) => {
    // The source of a figure is the citation after it, or else the last one before it.
    const [before, after] = [line.slice(0, mention.index), line.slice(mention.index)].map(citedNumbers)
    const source = cited.find((s) => s.number === (after?.[0] ?? before?.at(-1))) ?? (new Set(cited.map((s) => s.paper_uid)).size === 1 ? cited[0] : undefined)
    return source ? [{ source, number: Number(mention[1]), at: start + mention.index }] : []
  })).filter(isNew)
  const others = cited.flatMap((source) => mentioned(source.text).map((number) => ({ source, number }))).filter(isNew)
  return { named, others }
}

/** Where the drawing is inside its picture. Null when it is cut off at the top, or when nothing was drawn. */
export function drawnArea({ data, width, height }: { data: Uint8ClampedArray; width: number; height: number }): Box | null {
  let [left, right, top, bottom] = [width, -1, height, -1]
  for (let i = 0; i < data.length; i += 4) {
    if (Math.min(data[i] ?? 255, data[i + 1] ?? 255, data[i + 2] ?? 255) > 245) continue
    const x = (i / 4) % width
    const y = Math.floor(i / 4 / width)
    left = Math.min(left, x)
    right = Math.max(right, x)
    top = Math.min(top, y)
    bottom = y
  }
  return right < 0 || top === 0 ? null : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 }
}

/** The font and size in which most of the paper is written. */
export function bodyText(pages: TextPart[][]): BodyText | null {
  const counts = new Map<string, { body: BodyText; letters: number }>()
  for (const { font, height, text } of pages.flat()) {
    const size = Math.round(height * 2) / 2
    const key = `${font} ${size}`
    const count = counts.get(key) ?? { body: { font, height: size }, letters: 0 }
    count.letters += text.trim().length
    counts.set(key, count)
  }
  return [...counts.values()].sort((a, b) => b.letters - a.letters)[0]?.body ?? null
}

function toLines(parts: TextPart[]): Line[] {
  const lines: Line[] = []
  const letters = new Map<Line, number>()
  for (const part of parts) {
    if (!part.text.trim()) continue
    const last = lines.at(-1)
    const right = part.x + part.width
    const bottom = part.y + part.height
    const gap = last ? part.x - last.right : 0
    if (last && Math.abs(bottom - last.bottom) < last.height * 0.6 && gap < 10 && gap > -3) {
      last.text += (gap > 1 ? ' ' : '') + part.text
      // The font of a line is that of its longest part, because a formula or a bold word may come first.
      if (part.text.length > (letters.get(last) ?? 0)) {
        last.font = part.font
        last.height = part.height
        letters.set(last, part.text.length)
      }
      last.y = Math.min(last.y, part.y)
      last.right = Math.max(last.right, right)
      last.bottom = Math.max(last.bottom, bottom)
      last.width = last.right - last.x
    } else {
      const line = { ...part, right, bottom }
      lines.push(line)
      letters.set(line, part.text.length)
    }
  }
  return lines
}

const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]

/**
 * Finds the caption of a figure on a page, and the area from the text above it to the end of the caption.
 * `area` is null when the caption is there but nothing fits above it. Then the page can only be opened, because a figure that is cut off must not be shown.
 */
export function findFigure(parts: TextPart[], page: { width: number; height: number }, body: BodyText, number: number): { area: Box | null } | null {
  const lines = toLines(parts)
  const isBody = (line: Line) => line.font === body.font && Math.abs(line.height - body.height) < 0.6
  const overlaps = (a: { x: number; right: number }, b: { x: number; right: number }) => a.x < b.right - 2 && b.x < a.right - 2
  const start = new RegExp(`^(?:Figure|Fig\\.?)\\s*${number}\\s*[:.|]`, 'i')

  const caption = lines.find((line) => {
    if (!start.test(line.text)) return false
    // A sentence that begins with "Figure 3." has the rest of its paragraph right above it.
    return !lines.some((above) => above !== line && isBody(above) && isBody(line) && overlaps(above, line) && above.bottom < line.bottom - 2 && line.y - above.bottom < line.height * 0.5)
  })
  if (!caption) return null

  const block = [caption]
  let captionEnd = caption.bottom
  for (const line of lines.filter((l) => l.y > caption.y + 2 && overlaps(l, caption)).sort((a, b) => a.bottom - b.bottom)) {
    if (line.y - captionEnd > caption.height * 0.5) break
    if (Math.abs(line.height - caption.height) > 1) continue
    block.push(line)
    captionEnd = line.bottom
  }
  const captionBox = { x: Math.min(...block.map((l) => l.x)), right: Math.max(...block.map((l) => l.right)) }

  const bodyWidth = median(lines.filter((l) => isBody(l) && l.text.length > 25).map((l) => l.width)) ?? page.width * 0.7
  const middle = page.width / 2
  const isWide = bodyWidth > page.width * 0.5 || (captionBox.x < middle - 15 && captionBox.right > middle + 15)
  const column = isWide ? { x: page.width * MARGIN, right: page.width * (1 - MARGIN) } : captionBox.right <= middle + 15 ? { x: page.width * MARGIN, right: middle } : { x: middle, right: page.width * (1 - MARGIN) }
  const lineWidth = isWide ? Math.min(bodyWidth, page.width * 0.4) : bodyWidth

  // The running title is left in the picture: it often has a line right below it, and a figure may start at the same height.
  const above = lines.filter((l) => l !== caption && l.bottom > page.height * 0.07 && l.bottom < caption.y + 2 && overlaps(l, column)).sort((a, b) => a.bottom - b.bottom)
  let top = 0
  let text: Line | null = null
  for (const line of above) {
    const isText = isBody(line) && line.width > lineWidth * 0.75
    // A title or a list of authors runs over both columns, a figure in one column does not.
    const isOutside = line.x < column.x - 5 || line.right > column.right + 5
    const goesOn = text !== null && line.y - text.bottom < line.height * 0.5 && Math.abs(line.height - text.height) < 0.6 && line.font === text.font
    if (!isText && !isOutside && !goesOn && !CAPTION.test(line.text)) continue
    text = line
    top = Math.max(top, line.bottom)
  }
  // Text goes on right below, so this may be the middle of a figure that is set in the font of the paper.
  const isUnsure = text !== null && above.some((l) => l.bottom > top + 2 && l.y - top < body.height * 0.5)
  if (isUnsure || caption.y - top < 40) return { area: null }
  const y = top && top + body.height * 0.35 // Letters such as "g" go below the line.
  return { area: { x: column.x, y, width: column.right - column.x, height: captionEnd + body.height * 0.35 - y } }
}
