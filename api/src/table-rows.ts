// Tables come out of a PDF as rows of a name and its numbers. Code reads those rows, so that no model has to copy a number.

export interface TableRow {
  label: string
  values: string[]
  start: number
  end: number
}

const VALUE = String.raw`(?:\d[\d.,]*%?(?:/(?:\d[\d.,]*%?|-))?[*∗†]?|[-–])(?=\s|$)`
const REMARK = String.raw`(?:\s?[*∗†‡])?(?:\s(?:\([^()]{1,20}\)|\[\d+\]|prompt(?:ing)?))*`
// "Beta + Alpha" and "Beta without Alpha" are other systems than Alpha.
const JOINED = /(?:\+|\bwith|\bwithout|\bw\/o?\.?)\s*$/i
const LONGEST_TABLE = 1500

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** "Alpha-Seq." stands for "Alpha-Sequence". */
const shortForms = (name: string) => {
  const parts = /^(.*[-\s])([A-Za-z]{5,})$/.exec(name)
  return parts ? [3, 4, 5].map((length) => `${parts[1]}${parts[2]?.slice(0, length)}.`) : []
}

export function findRows(text: string, names: string[]): TableRow[] {
  const known = names.flatMap((name) => [name, ...shortForms(name)]).sort((a, b) => b.length - a.length).map((name) => escape(name).replace(/\s+/g, '\\s+'))
  const row = new RegExp(`(?<![\\w-])((?:${known.join('|')})${REMARK})\\s((?:${VALUE}\\s?)+)`, 'gi')
  return [...text.matchAll(row)].flatMap((match) => {
    const [all, label = '', numbers = ''] = match
    const values = numbers.trim().split(/\s+/)
    const isTable = values.some((v) => /\d[.,]\d|%/.test(v)) || values.filter((v) => /\d/.test(v)).length > 1
    if (!isTable || JOINED.test(text.slice(0, match.index))) return []
    return [{ label, values, start: match.index, end: match.index + all.trimEnd().length }]
  })
}

const CAPTION = /\bTable\s+[A-Z]?\d+\s*[:.]/g

/** The rows that can be compared, one for each thing or null: of one table, and as long as each other, because a gap would shift the columns. */
export function groupRows(text: string, rowsOf: TableRow[][]): (TableRow | null)[][] {
  const captions = [...text.matchAll(CAPTION)].map((m) => m.index)
  const placeOf = (row: TableRow) => `${captions.filter((at) => at < row.start).length} ${row.values.length}`
  const places = new Set(rowsOf.flat().sort((a, b) => a.start - b.start).map(placeOf))
  return [...places].flatMap((place) => {
    const own = rowsOf.map((rows) => rows.filter((row) => placeOf(row) === place))
    const present = own.filter((rows) => rows.length > 0)
    if (present.length < 2) return []
    return blocksOf(own, present.length) ?? own.reduce<(TableRow | null)[][]>((sets, rows) => sets.flatMap((set) => (rows.length > 0 ? rows : [null]).map((row) => [...set, row])), [[]])
      .filter((set) => {
        const starts = set.flatMap((row) => row?.start ?? [])
        return Math.max(...starts) - Math.min(...starts) < LONGEST_TABLE
      })
  })
}

/** A table with a block for each model repeats all rows, and only rows of one block belong together. */
function blocksOf(own: TableRow[][], size: number): (TableRow | null)[][] | null {
  const inOrder = own.flatMap((rows, thing) => rows.map((row) => ({ row, thing }))).sort((a, b) => a.row.start - b.row.start)
  if (inOrder.length === size || inOrder.length % size !== 0) return null
  const blocks = Array.from({ length: inOrder.length / size }, (_, i) => inOrder.slice(i * size, (i + 1) * size))
  if (blocks.some((block) => new Set(block.map((b) => b.thing)).size < size)) return null
  return blocks.map((block) => own.map((_, thing) => block.find((b) => b.thing === thing)?.row ?? null))
}

export interface Page<P> {
  text: string
  /** The passage that holds this stretch, or else the one it begins in. */
  passageAt: (start: number, end: number) => P
}

/** Passages overlap, and a table can be cut in the middle of a row. */
export function joinPage<P extends { text: string }>(passages: P[]): Page<P> {
  let text = ''
  const places: { start: number; end: number; passage: P }[] = []
  for (const passage of passages) {
    let shared = Math.min(text.length, passage.text.length)
    while (shared > 0 && !text.endsWith(passage.text.slice(0, shared))) shared--
    const start = text.length - shared + (shared === 0 && text ? 1 : 0)
    text = shared === 0 && text ? `${text} ${passage.text}` : text + passage.text.slice(shared)
    places.push({ start, end: text.length, passage })
  }
  return {
    text,
    passageAt: (start, end) => (places.find((p) => p.start <= start && p.end >= end) ?? places.findLast((p) => p.start <= start) ?? places[0])!.passage,
  }
}
