// Measures how many needed facts the search finds, with the question as one search and split into one search for each fact.
//   EVAL_SET=library bun eval/split.ts      calls OpenRouter (about $0.03) and needs the test databases. MAX_COST=0.08 stops it.
import '../api/test-db/setup'
import { indexSamplePapers } from './papers'
import { loadQuestions, questionSet } from './questions'
import { type Chunk, factsOf, holds } from './score'

const { DEFAULT_LIBRARY, closeDatabase, prepareDatabase } = await import('../api/src/db')
const { env } = await import('../api/src/env')
const { closeGraph } = await import('../api/src/graph')
const { generate } = await import('../api/src/llm')
const { findPassages, listPapers } = await import('../api/src/search')
const { mergeParts, splitQuestion } = await import('../api/src/split-question')
const { prepareVectors } = await import('../api/src/vectors')

const MAX_COST = Number(process.env.MAX_COST ?? 0.08)
const LIMITS = [5, 10, 15]
const AT_ONCE = 3

await Promise.all([prepareDatabase(), prepareVectors()])
const arxivId = await indexSamplePapers({ graph: false })

let spent = 0
const realFetch = globalThis.fetch
globalThis.fetch = Object.assign(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
  const paid = String(input).startsWith(env.openRouterUrl)
  if (paid && spent >= MAX_COST) throw new Error(`Stopped, because $${MAX_COST} is spent.`)
  const response = await realFetch(input, init)
  if (paid && response.ok) spent += ((await response.clone().json()) as { usage?: { cost?: number } }).usage?.cost ?? 0
  return response
}, { preconnect: realFetch.preconnect })

const scope = { libraryUid: DEFAULT_LIBRARY }
const papers = await listPapers(scope)
const questions = (await loadQuestions()).filter((q) => q.evidence.length > 0)
type Found = Awaited<ReturnType<typeof findPassages>>['matches']
const toChunks = (found: Found): Chunk[] => found.map((s) => ({ paper: arxivId.get(s.paperUid)!, page: s.page, text: s.text }))

const rows: { id: string; facts: number; parts: number; one: number[]; split: number[]; both: number[]; searches: string[] }[] = []
const queue = [...questions]
await Promise.all(Array.from({ length: AT_ONCE }, async () => {
  for (let q = queue.shift(); q; q = queue.shift()) {
    const { searches } = await splitQuestion({ question: q.question, papers, generate: (system, user) => generate('split-question', system, user, { json: true }) })
    const { matches: one } = await findPassages(q.question, scope, Math.max(...LIMITS))
    const parts = await Promise.all(searches.map(async (s) => (await findPassages(s.query, { ...scope, paperUid: s.paperUid }, Math.max(...LIMITS))).matches))
    const facts = factsOf(q)
    const count = (found: Found, limit: number) => {
      const chunks = toChunks(found.slice(0, limit))
      return facts.filter((fact) => chunks.some((c) => fact.some((e) => holds(q, c, e)))).length
    }
    rows.push({
      id: q.id, facts: facts.length, parts: searches.length,
      one: LIMITS.map((k) => count(one, k)),
      split: LIMITS.map((k) => count(parts.length > 0 ? mergeParts(parts, k) : one, k)),
      both: LIMITS.map((k) => count(parts.length > 0 ? mergeParts([one, ...parts], k) : one, k)),
      searches: searches.map((s) => `${s.query} @${s.paperUid ? arxivId.get(s.paperUid) : 'all'}`),
    })
  }
}))

rows.sort((a, b) => a.id.localeCompare(b.id))
await Bun.write(new URL(`results/split-${questionSet}.json`, import.meta.url), JSON.stringify(rows, null, 1))
for (const [name, some] of [['one fact', rows.filter((r) => r.facts === 1)], ['several facts', rows.filter((r) => r.facts > 1)]] as const) {
  if (some.length === 0) continue
  const facts = some.reduce((s, r) => s + r.facts, 0)
  const total = (pick: (r: (typeof rows)[number]) => number[], i: number) => some.reduce((s, r) => s + pick(r)[i]!, 0)
  console.log(`\n${questionSet}, ${name}: ${some.length} questions, ${facts} facts, ${some.filter((r) => r.parts > 0).length} questions split`)
  console.table(LIMITS.map((k, i) => ({ passages: k, 'one search': total((r) => r.one, i), 'split': total((r) => r.split, i), 'split and the question': total((r) => r.both, i) })))
}
console.log(`$${spent.toFixed(4)} paid`)
await Promise.all([closeDatabase(), closeGraph()])
