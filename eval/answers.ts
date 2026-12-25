// Answers every question and records the cited passages, price and time. Calls OpenRouter.
//   bun eval/answers.ts [mode...]   asks only these modes, and keeps the recorded answers of the others
// REPEATS=1 changes how often each question is asked.
// MAX_COST=0.05 changes how many dollars one run may spend.
// AT_ONCE=4 asks fewer questions at the same time, for when little credit is left.
// RETRY=1 asks only what failed or was not asked in the last run, and keeps every other answer.
// ONLY=multi-41,multi-42 asks only these questions.
import '../api/test-db/setup'
import { AsyncLocalStorage } from 'node:async_hooks'
import type { Answer, Mode, Step } from './judge'
import { loadQuestions, questionSet, resultFile } from './questions'
import { indexSamplePapers, librarySize, listAnswersFile } from './papers'
import { type Chunk, type Question, containsQuote } from './score'

const { answerQuestion, answerWithAgent } = await import('../api/src/answer')
const { writeAnswer } = await import('../api/src/answer-writer')
const { generate } = await import('../api/src/llm')
const { findPassages } = await import('../api/src/search')
const { DEFAULT_LIBRARY, closeDatabase, db, prepareDatabase } = await import('../api/src/db')
const { env } = await import('../api/src/env')
const { closeGraph, prepareGraph } = await import('../api/src/graph')
const { prepareVectors } = await import('../api/src/vectors')
const { chunks, papers } = await import('../api/src/schema')

const AT_ONCE = Number(process.env.AT_ONCE ?? 12) // OpenRouter holds back money for each open request, and refuses more than the balance covers.
// The model answers differently each time, so one answer cannot show a small difference. The library set accepts that to save money.
const REPEATS = Number(process.env.REPEATS ?? (questionSet === 'library' ? 1 : 3))
const MAX_COST = Number(process.env.MAX_COST ?? 0.15)
const only = process.env.ONLY?.split(',')
const questions = (await loadQuestions()).filter((q) => !only || only.includes(q.id))
// Quick is plain RAG. The agent without the graph shows what the graph itself adds.
// With 20 passages it reads as much as an agent does, so it cannot lose only because it saw less.
const ALL_MODES: Mode[] = ['quick', 'quick that splits', 'quick with 10 passages', 'quick with 20 passages', 'agent', 'agent that chooses', 'agent without graph']
const chosen = process.argv.slice(2)
const unknown = chosen.filter((name) => !ALL_MODES.some((mode) => mode === name))
if (unknown.length > 0) throw new Error(`Unknown mode: ${unknown.join(', ')}. Choose from: ${ALL_MODES.join(', ')}`)
const asked = ALL_MODES.filter((mode) => chosen.length === 0 || chosen.includes(mode))

// Adds up what OpenRouter charged for each answer, the same way for every mode.
const bill = new AsyncLocalStorage<{ cost: number }>()
const realFetch = globalThis.fetch
globalThis.fetch = Object.assign(
  async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const response = await realFetch(input, init)
    const account = bill.getStore()
    const url = input instanceof Request ? input.url : String(input)
    if (account && response.ok && url.startsWith(env.openRouterUrl)) {
      const { usage } = (await response.clone().json()) as { usage?: { cost?: number } }
      if (usage?.cost === undefined) throw new Error(`OpenRouter did not report a price for ${url}`)
      account.cost += usage.cost
    }
    return response
  },
  { preconnect: realFetch.preconnect },
)

await Promise.all([prepareDatabase(), prepareGraph(), prepareVectors()])
const arxivId = await indexSamplePapers({ graph: true })
const paperIds = new Map((await db.select().from(papers)).map((paper) => [paper.id, arxivId.get(paper.uid) ?? paper.uid]))

// A wrong quote or page in the questions would quietly lower every citation score.
const stored = await db.select().from(chunks)
for (const q of questions) {
  for (const e of q.evidence) {
    const paper = e.paper ?? q.paper
    if (!stored.some((c) => paperIds.get(c.paperId) === paper && c.page === e.page && containsQuote(c.text, e.quote))) {
      throw new Error(`${q.id}: "${e.quote}" is not on page ${e.page} of ${paper}`)
    }
  }
}

const scope = { libraryUid: DEFAULT_LIBRARY }
type Reply = { content: string; steps?: Step[]; sources: { paperUid?: string; page?: number; text: string; url?: string }[] }

async function quick(question: string, split = false): Promise<Reply> {
  const { content, sources } = await answerQuestion(question, scope, { split })
  const cited = new Set([...content.matchAll(/\[([\d,\s]+)\]/g)].flatMap((m) => m[1]!.split(',').map(Number)))
  return { content, sources: sources.filter((_, i) => cited.has(i + 1)) }
}

async function quickWith(limit: number, question: string): Promise<Reply> {
  const { matches } = await findPassages(question, scope, limit)
  const { content, cited } = await writeAnswer({ question, passages: matches, generate: (system, user) => generate('generate-answer', system, user) })
  return { content, sources: matches.filter((_, i) => cited.has(i + 1)) }
}

async function agent(question: string, graph: boolean | 'choose'): Promise<Reply> {
  const begin = performance.now()
  const now = () => (performance.now() - begin) / 1000
  const steps: Step[] = []
  let round: { id: string; tool: string; input: string }[] = []
  let start = 0
  for await (const event of answerWithAgent(question, scope, { graph })) {
    if (event.type === 'answer') return { ...event, steps }
    if (event.type === 'calls') {
      round = event.calls
      start = now()
      continue
    }
    for (const { id, ...result } of event.results) {
      const call = round.find((c) => c.id === id)
      if (call) steps.push({ tool: call.tool, input: call.input, start, end: now(), ...result })
    }
  }
  throw new Error('The agent ended without an answer.')
}

const modes: Record<Mode, (question: string) => Promise<Reply>> = {
  quick: (q) => quick(q),
  'quick that splits': (q) => quick(q, true),
  'quick with 10 passages': (q) => quickWith(10, q),
  'quick with 20 passages': (q) => quickWith(20, q),
  agent: (q) => agent(q, true),
  'agent that chooses': (q) => agent(q, 'choose'),
  'agent without graph': (q) => agent(q, false),
}

async function record(q: Question, mode: Mode, run: number): Promise<Answer> {
  const account = { cost: 0 }
  const start = performance.now()
  const done = (rest: Pick<Answer, 'content' | 'sources' | 'steps' | 'error'>): Answer => ({
    // Holds the text too, so a person's grade can never end up on a newer answer.
    key: `${q.id}|${mode}|${run}|${Bun.hash(rest.content).toString(36)}`, id: q.id, mode, cost: account.cost, seconds: (performance.now() - start) / 1000, ...rest,
  })
  try {
    const reply = await bill.run(account, () => modes[mode](q.question))
    const sources: Chunk[] = reply.sources.map((s) => ({
      paper: (s.paperUid && arxivId.get(s.paperUid)) || s.url || 'unknown', page: s.page ?? 0, text: s.text,
    }))
    return done({ content: reply.content, steps: reply.steps, sources })
  } catch (error) {
    return done({ content: '', sources: [], error: String(error) })
  }
}

const recorded = questionSet === 'lists' ? listAnswersFile(librarySize) : resultFile('answers.json')
const before: Answer[] = (await recorded.exists()) ? ((await recorded.json()) as (Answer | null)[]).filter((a) => a !== null) : []
const answered = process.env.RETRY ? before.filter((a) => asked.includes(a.mode) && !a.error) : []
const isAnswered = (q: Question, mode: Mode, run: number) => answered.some((a) => a.key.startsWith(`${q.id}|${mode}|${run}|`))
// Modes take turns, so a slow moment at the provider does not hit only one of them.
const jobs = Array.from({ length: REPEATS }, (_, i) => i + 1).flatMap((run) =>
  questions.flatMap((q) => asked.map((mode) => ({ q, mode, run }))),
).filter(({ q, mode, run }) => !isAnswered(q, mode, run))
const answers: Answer[] = []
let next = 0
let spent = 0
// An answer shows its price only at the end, so each open one is counted as the dearest so far.
let open = 0
let dearest = 0.005
const mayAsk = () => next < jobs.length && spent + (open + 1) * dearest <= MAX_COST
await Promise.all(
  Array.from({ length: AT_ONCE }, async () => {
    while (mayAsk()) {
      const index = next++
      open++
      const job = jobs[index]!
      const answer = await record(job.q, job.mode, job.run)
      open--
      spent += answer.cost
      dearest = Math.max(dearest, answer.cost)
      answers[index] = answer
    }
  }),
)
const kept = [...before.filter((a) => ALL_MODES.includes(a.mode) && !asked.includes(a.mode)), ...answered]
await Bun.write(recorded, JSON.stringify([...kept, ...answers], null, 1))
const failed = answers.filter((a) => a.error)
console.log(`${answers.length} answers, ${failed.length} failed, $${answers.reduce((sum, a) => sum + a.cost, 0).toFixed(3)}`)
if (next < jobs.length) console.log(`STOPPED after $${MAX_COST}: ${jobs.length - next} questions were not asked.`)
for (const a of failed) console.log(`  ${a.key}: ${a.error}`)
await Promise.all([closeDatabase(), closeGraph()])
