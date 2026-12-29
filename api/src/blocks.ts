import type { Citation } from './citations'

// A file is one markdown text. Its blocks are the parts that can be marked or edited alone: a paragraph, heading, table or list item.

export interface Block {
  text: string
  start: number
  end: number
}

const isItem = (line: string) => /^(?:[-*+]|\d+[.)])\s/.test(line)
const isHeading = (line: string) => /^#{1,6}\s/.test(line)
const isFence = (line: string) => /^\s*(?:```|~~~)/.test(line)

export function toBlocks(content: string): Block[] {
  const blocks: Block[] = []
  let inCode = false
  let afterBlank = true
  let start = 0
  for (const line of content.split('\n')) {
    const end = start + line.length
    const last = blocks.at(-1)
    if (inCode && last) last.end = end
    else if (line.trim()) {
      // An indented line after a blank one still belongs to its list item.
      const startsNew = !last || isItem(line) || isHeading(line) || isHeading(content.slice(last.start, last.end)) || (afterBlank && !/^\s/.test(line))
      if (startsNew) blocks.push({ text: '', start, end })
      else last.end = end
    }
    if (isFence(line)) inCode = !inCode
    afterBlank = !line.trim()
    start = end + 1
  }
  return blocks.map((b) => ({ ...b, text: content.slice(b.start, b.end) }))
}

/** Puts a new text in the place of the blocks `from` to `to`. */
export function replaceBlocks(content: string, from: number, to: number, text: string): string {
  const blocks = toBlocks(content)
  const [first, last] = [blocks[from], blocks[to]]
  if (!first || !last || from > to) throw new RangeError('These blocks are not in the text.')
  const added = toBlocks(text)
  // Without a blank line, a paragraph next to a list item would become a part of it.
  const gap = (one?: Block, other?: Block) => (one && other && isItem(one.text) && isItem(other.text) ? '\n' : '\n\n')
  const parts = [content.slice(0, first.start).trimEnd(), text.trim(), content.slice(last.end).trimStart()]
  if (added.length === 0) return [parts[0], parts[2]].filter(Boolean).join(gap(blocks[from - 1], blocks[to + 1]))
  return `${parts[0] ? parts[0] + gap(blocks[from - 1], added[0]) : ''}${parts[1]}${parts[2] ? gap(added.at(-1), blocks[to + 1]) + parts[2] : ''}`
}

/** `checked` holds the blocks as the app wrote them. */
export const isByHand = (text: string, checked: string[]) => !checked.includes(text)

/** Adds sources to a list, each once, and tells how the numbers of the added text change. */
export function joinSources(known: Citation[], added: Citation[]) {
  const sources = [...known]
  const numbers = new Map<number, number>()
  for (const source of added) {
    let same = sources.find((s) => s.chunk_uid === source.chunk_uid)
    if (!same) {
      same = { ...source, number: Math.max(0, ...sources.map((s) => s.number)) + 1 }
      sources.push(same)
    }
    numbers.set(source.number, same.number)
  }
  // A number that the user typed without a source would point at another one here.
  const renumber = (text: string) => text.replace(/([ \t]?)\[(\d+(?:\s*,\s*\d+)*)\](?!\()/g, (_, space: string, list: string) => {
    const found = [...new Set(list.split(',').flatMap((n) => numbers.get(Number(n)) ?? []))]
    return found.length > 0 ? `${space}[${found.join(', ')}]` : ''
  })
  return { sources, renumber }
}
