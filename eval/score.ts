export interface Question {
  id: string
  paper: string | null
  language: string
  question: string
  answer: string
  evidence: { paper?: string; page: number; quote: string; fact?: number }[]
  /** Only in the set `lists`: the arXiv ids of the papers a complete answer names, and of those it may name. */
  papers?: string[]
  optional?: string[]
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

/** The facts an answer needs. Quotes from one paper show the same fact unless they are numbered. */
export const factsOf = (question: Question) =>
  [...Map.groupBy(question.evidence, (e) => `${e.paper ?? question.paper} ${e.fact ?? ''}`).values()]

export const holds = (question: Question, chunk: Chunk, evidence: Question['evidence'][number]) =>
  chunk.paper === (evidence.paper ?? question.paper) && containsQuote(chunk.text, evidence.quote)

/** The rank is the place in the results where the last fact the question needs turns up. */
export function scoreQuestion(question: Question, chunks: Chunk[], k: number): Row {
  const places = factsOf(question).map((fact) => {
    const index = chunks.slice(0, k).findIndex((chunk) => fact.some((e) => holds(question, chunk, e)))
    return { fact, index }
  })
  const last = places.reduce((a, b) => (b.index > a.index ? b : a))
  const chunk = chunks[last.index]
  if (!chunk || places.some((p) => p.index < 0)) return { id: question.id, rank: null, citedPage: null, evidencePage: null }
  const found = last.fact.filter((e) => holds(question, chunk, e))
  const evidencePage = found.find((e) => e.page === chunk.page)?.page ?? found[0]?.page ?? null
  return { id: question.id, rank: last.index + 1, citedPage: chunk.page, evidencePage }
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
  const { loadQuestions, questionSet } = await import('./questions')
  const questions = await loadQuestions()
  const groups = { 'one fact': (q: Question) => factsOf(q).length === 1, 'several facts': (q: Question) => factsOf(q).length > 1 }
  for (const file of files) {
    const runs: Record<string, Results> = await Bun.file(file).json()
    for (const [name, results] of Object.entries(runs)) {
      for (const [group, belongs] of Object.entries(groups)) {
        const chosen = questions.filter(belongs)
        const at = [5, 10, 20].map((k) => `top ${k} ${summarize(chosen, results, k).found}`).join(', ')
        const s = summarize(chosen, results)
        console.log(`${name}, ${group} (${s.questions} questions): everything found in ${at}. First ${s.foundFirst}, MRR ${s.meanReciprocalRank.toFixed(2)}, exact page ${s.exactPage}/${s.found}`)
        const missing = s.rows.filter((r) => r.rank === null).map((r) => r.id)
        // Which final questions fail stays hidden, so nobody tunes for them.
        if (missing.length > 0 && questionSet !== 'final') console.log(`  not complete in top 5: ${missing.join(', ')}`)
      }
    }
  }
}
