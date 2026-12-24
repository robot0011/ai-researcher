export interface TextRange {
  /** Position in the list of text parts. */
  index: number
  start: number
  end: number
}

// A PDF stores a page as many small parts and splits words freely, so whitespace says nothing.
// One character on the page can stand for several, such as the ligature "ﬃ".
const letters = (char: string) => char.normalize('NFKC').replace(/[\s\0]/g, '')

/** Finds where a passage is in the text parts of a page. Returns nothing rather than a guess. */
export function findPassage(parts: string[], passage: string): TextRange[] {
  const wanted = letters(passage)
  if (!wanted) return []

  let text = ''
  const origins: { index: number; at: number }[] = []
  for (const [index, part] of parts.entries()) {
    for (let at = 0; at < part.length; at++) {
      const found = letters(part.charAt(at))
      text += found
      for (let i = 0; i < found.length; i++) origins.push({ index, at })
    }
  }

  const start = text.indexOf(wanted)
  if (start < 0) return []
  const ranges = new Map<number, TextRange>()
  for (const { index, at } of origins.slice(start, start + wanted.length)) {
    const range = ranges.get(index)
    if (range) range.end = at + 1
    else ranges.set(index, { index, start: at, end: at + 1 })
  }
  return [...ranges.values()]
}
