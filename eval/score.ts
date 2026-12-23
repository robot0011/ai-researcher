export interface Question {
  id: string
  paper: string | null
  language: string
  question: string
  answer: string
  evidence: { paper?: string; page: number; quote: string }[]
}

export interface Chunk {
  paper: string
  page: number
  text: string
}

export type Results = Record<string, Chunk[]>

export interface Row {
  id: string
  rank: number | null
  citedPage: number | null
  evidencePage: number | null
}

const normalize = (text: string) =>
  text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}%@]/gu, '')

export const containsQuote = (text: string, quote: string) => normalize(text).includes(normalize(quote))

export function scoreQuestion(question: Question, chunks: Chunk[], k: number): Row {
  for (const [index, chunk] of chunks.slice(0, k).entries()) {
    if (chunk.paper !== question.paper) continue
    const found = question.evidence.filter((e) => containsQuote(chunk.text, e.quote))
    if (found.length === 0) continue
    const evidencePage = found.find((e) => e.page === chunk.page)?.page ?? found[0]?.page ?? null
    return { id: question.id, rank: index + 1, citedPage: chunk.page, evidencePage }
  }
  return { id: question.id, rank: null, citedPage: null, evidencePage: null }
}

export function summarize(questions: Question[], results: Results, k = 5) {
  const answerable = questions.filter((q) => q.evidence.length > 0)
  const missing = answerable.filter((q) => !results[q.id]).map((q) => q.id)
  if (missing.length > 0) throw new Error(`No results for: ${missing.join(', ')}`)

  const rows = answerable.map((q) => scoreQuestion(q, results[q.id] ?? [], k))
  const hits = rows.filter((r) => r.rank !== null)
  return {
    questions: rows.length,
    found: hits.length,
    foundFirst: hits.filter((r) => r.rank === 1).length,
    exactPage: hits.filter((r) => r.citedPage === r.evidencePage).length,
    meanReciprocalRank: hits.reduce((sum, r) => sum + 1 / (r.rank ?? 1), 0) / rows.length,
    rows,
  }
}

if (import.meta.main) {
  const files = process.argv.slice(2)
  if (files.length === 0) throw new Error('Usage: bun eval/score.ts <results.json> [more results]')
  const questions: Question[] = await Bun.file(new URL('dataset.json', import.meta.url)).json()
  for (const file of files) {
    const runs: Record<string, Results> = await Bun.file(file).json()
    for (const [name, results] of Object.entries(runs)) {
      const s = summarize(questions, results)
      console.log(
        `${name}: source in top 5 ${s.found}/${s.questions}, ranked first ${s.foundFirst}/${s.questions}, ` +
          `exact page ${s.exactPage}/${s.found}, MRR ${s.meanReciprocalRank.toFixed(2)}`,
      )
      for (const r of s.rows) {
        if (r.rank === null) console.log(`  ${r.id}: source not found`)
        else if (r.citedPage !== r.evidencePage) console.log(`  ${r.id}: cites p.${r.citedPage}, text is on p.${r.evidencePage}`)
      }
    }
  }
}
