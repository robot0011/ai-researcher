// Answers every question in each mode and records the cited passages, price and time. Calls OpenRouter.
import '../api/test-db/setup'
import { AsyncLocalStorage } from 'node:async_hooks'
import { Glob } from 'bun'
import type { Answer, Mode, Step } from './judge'
import { type Chunk, type Question, containsQuote } from './score'

const { answerQuestion, answerWithAgent } = await import('../api/src/answer')
const { DEFAULT_LIBRARY, closeDatabase, db, prepareDatabase } = await import('../api/src/db')
const { env } = await import('../api/src/env')
const { closeGraph, prepareGraph } = await import('../api/src/graph')
const { indexPaper, savePaper } = await import('../api/src/papers')
const { chunks, libraries, papers } = await import('../api/src/schema')

const AT_ONCE = 24
const REPEATS = 3 // The model answers differently each time, and one lucky answer looks like a better mode.
const file = (name: string) => Bun.file(new URL(name, import.meta.url))
const questions: Question[] = [...(await file('dataset.json').json()), ...(await file('dataset-multi.json').json())]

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

await Promise.all([prepareDatabase(), prepareGraph()])
const [library] = await db.select().from(libraries)
if (!library) throw new Error('The default library is missing.')
const arxivId = new Map<string, string>()
const sampleDir = new URL('../sample_papers/', import.meta.url)
await Promise.all(
  [...new Glob('*.pdf').scanSync(Bun.fileURLToPath(sampleDir))].map(async (name) => {
    const pdf = await Bun.file(new URL(name, sampleDir)).bytes()
    const paper = await savePaper(library.id, name, pdf)
    arxivId.set(paper.uid, name.split('_')[0] ?? name)
    await indexPaper(paper, pdf)
  }),
)
const paperIds = new Map<number, string>()
for (const paper of await db.select().from(papers)) {
  if (paper.status !== 'indexed') throw new Error(`${paper.title}: ${paper.errorMessage}`)
  paperIds.set(paper.id, arxivId.get(paper.uid) ?? paper.uid)
}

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

async function quick(question: string, graph: boolean): Promise<Reply> {
  const { content, sources } = await answerQuestion(question, scope, { graph })
  const cited = new Set([...content.matchAll(/\[([\d,\s]+)\]/g)].flatMap((m) => m[1]!.split(',').map(Number)))
  return { content, sources: sources.filter((_, i) => cited.has(i + 1)) }
}

async function agent(question: string, graph: boolean): Promise<Reply> {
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
  quick: (q) => quick(q, true),
  'quick without graph': (q) => quick(q, false),
  agent: (q) => agent(q, true),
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

// Modes take turns, so a slow moment at the provider does not hit only one of them.
const jobs = Array.from({ length: REPEATS }, (_, i) => i + 1).flatMap((run) =>
  questions.flatMap((q) => (Object.keys(modes) as Mode[]).map((mode) => ({ q, mode, run }))),
)
const answers: Answer[] = []
let next = 0
await Promise.all(
  Array.from({ length: AT_ONCE }, async () => {
    while (next < jobs.length) {
      const index = next++
      const job = jobs[index]!
      answers[index] = await record(job.q, job.mode, job.run)
    }
  }),
)
await Bun.write(file('results/answers.json'), JSON.stringify(answers, null, 1))
const failed = answers.filter((a) => a.error)
console.log(`${answers.length} answers, ${failed.length} failed, $${answers.reduce((sum, a) => sum + a.cost, 0).toFixed(3)}`)
for (const a of failed) console.log(`  ${a.key}: ${a.error}`)
await Promise.all([closeDatabase(), closeGraph()])
