// Reads the 20 sample papers for one topic and links their claims, to be checked by hand.
//   bun eval/review.ts ["topic"]      calls OpenRouter (about $0.04) and needs the test databases. MAX_COST=0.08 stops it.
import '../api/test-db/setup'
import { indexSamplePapers } from './papers'

const { DEFAULT_LIBRARY, closeDatabase, prepareDatabase } = await import('../api/src/db')
const { env } = await import('../api/src/env')
const { closeGraph } = await import('../api/src/graph')
const { generate } = await import('../api/src/llm')
const { planQuestions, reviewPapers, withoutSteps } = await import('../api/src/review')
const { listPapers, openForReview } = await import('../api/src/search')
const { prepareVectors } = await import('../api/src/vectors')

const MAX_COST = Number(process.env.MAX_COST ?? 0.08)
const topic = process.argv[2] ?? 'When does retrieval make the answers of a language model worse instead of better?'

await Promise.all([prepareDatabase(), prepareVectors()])
await indexSamplePapers({ graph: false })

let spent = 0
const realFetch = globalThis.fetch
globalThis.fetch = Object.assign(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
  const paid = String(input).startsWith(env.openRouterUrl)
  if (paid && spent >= MAX_COST) throw new Error(`Stopped, because $${MAX_COST} is spent.`)
  const response = await realFetch(input, init)
  if (paid && response.ok) spent += ((await response.clone().json()) as { usage?: { cost?: number } }).usage?.cost ?? 0
  return response
}, { preconnect: realFetch.preconnect })

const started = Date.now()
const papers = await listPapers({ libraryUid: DEFAULT_LIBRARY })
// The credit for the longest possible reply is held back, so 20 readers need a limit.
const ask: Parameters<typeof planQuestions>[1] = (name, system, user, { think }) => generate(name, system, user, { json: true, openRouter: true, think, maxTokens: think ? 12_000 : 2_500 })
const { questions } = await planQuestions(topic, ask)
const review = await withoutSteps(reviewPapers({ topic, questions, papers, openPaper: openForReview, generate: ask }))
await Bun.write(new URL('results/review.json', import.meta.url), JSON.stringify({ topic, questions, ...review }, null, 2))

const short = (title: string) => title.slice(0, 45)
const claim = (id: number) => {
  const c = review.claims.find((c) => c.id === id)!
  return `[${id}] question ${c.question}, ${short(c.paper.title)}, p. ${c.source.page}: ${c.text}\n        conditions: ${c.conditions ?? '-'}`
}
console.log(`\n${topic}\n${review.claims.length} claims from ${papers.length - review.silent.length - review.failed.length} papers, ${review.dropped} dropped, ${review.links.length} links, ${review.unconfirmed} not confirmed, $${spent.toFixed(4)}, ${Math.round((Date.now() - started) / 1000)} s`)
console.log(questions.map((q, i) => `${i + 1}. ${q}`).join('\n'))
console.log(`Nothing on the topic: ${review.silent.map((p) => short(p.title)).join('; ') || 'none'}\nNot read: ${review.failed.map((p) => short(p.title)).join('; ') || 'none'}`)
for (const theme of review.themes) console.log(`\n## ${theme.title}\n${theme.claims.map((id) => `    ${claim(id)}`).join('\n')}`)
for (const link of review.links) console.log(`\n${link.kind.toUpperCase()}: ${link.why}\n    ${claim(link.from)}\n    ${claim(link.to)}`)

await closeGraph()
await closeDatabase()
