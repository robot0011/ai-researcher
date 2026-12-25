import { startActiveObservation } from '@langfuse/tracing'
import { type AgentEvent, runAgent } from './agent'
import { callModel } from './agent-model'
import { writeAnswer } from './answer-writer'
import { recentQuestions } from './chats'
import { embed } from './embeddings'
import { env } from './env'
import { type GraphData, readEvidenceGraph } from './graph'
import { type LiteratureAnswer, nameLanguage, suggestPapers } from './literature'
import { LLMError, generate } from './llm'
import { type PaperTask, TASKS, type TaskPaper, runPaperTask } from './paper-tasks'
import { chunkUid } from './papers'
import { type Mode, chooseRoute, isPaperTask, papersForTask } from './route'
import { planSearch } from './search-plan'
import { type SearchScope, type Source, findPassages, listPapers, searchChunks } from './search'
import { type ChatReply, replyToChat } from './small-talk'
import { mergeParts, splitQuestion } from './split-question'
import { MAX_QUERY, MEMORY_TOOL, NOT_SENT, createTools } from './tools'
import { describeSources, observeAgent } from './tracing'
import { type WebAnswer, explainFromWeb } from './web'

export const EMPTY_LIBRARY = 'There are no indexed papers here yet. Upload a PDF first.'

interface QuickOptions {
  signal?: AbortSignal
  language?: string
  /** The evaluation turns this off to measure plain RAG. */
  split?: boolean
}

const PASSAGES_OF_PARTS = 10

/** Plain RAG, with one search for each fact the question needs. The passages go to the answer writer. The graph only shows what the cited passages say. */
export const answerQuestion = (question: string, scope: SearchScope, options: QuickOptions = {}) =>
  startActiveObservation('answer-question', async (chain) => {
    chain.update({ input: question, metadata: { ...scope } })
    const answer = await answerFromSearch(question, scope, options)
    chain.update({ output: answer.content })
    return answer
  }, { asType: 'chain' })

async function answerFromSearch(question: string, scope: SearchScope, { signal, language, split = true }: QuickOptions) {
  const { sources, searchCost } = await startActiveObservation('retrieve-passages', async (retriever) => {
    retriever.update({ input: question })
    const [whole, parts] = await Promise.all([findPassages(question, scope), split ? searchParts(question, scope, signal) : null])
    const sources = parts?.found.length ? mergeParts([whole.matches, ...parts.found], PASSAGES_OF_PARTS) : whole.matches
    retriever.update({ output: describeSources(sources) })
    return { sources, searchCost: parts?.cost ?? 0 }
  }, { asType: 'retriever' })
  if (sources.length === 0) {
    return { content: EMPTY_LIBRARY, sources, graph: { nodes: [], edges: [] }, cost: searchCost, missing: true }
  }

  const { content, cited, missing, cost } = await writeAnswer({
    question,
    passages: sources,
    language,
    generate: (system, user) => generate('generate-answer', system, user, { signal }),
  })
  const graph = await readEvidenceGraph(sources.filter((_, i) => cited.has(i + 1)).map((s) => s.uid))
  return { content, sources, graph, cost: cost + searchCost, missing }
}

/** Finds passages for each fact that a question needs. A question about one fact, or a library of one paper, has no parts. */
async function searchParts(question: string, scope: SearchScope, signal?: AbortSignal) {
  const papers = (await listPapers(scope)).filter((p) => p.status === 'indexed')
  if (papers.length < 2) return { found: [], cost: 0 }
  const { searches, cost } = await splitQuestion({ question, papers, generate: (system, user) => generate('split-question', system, user, { json: true, signal }) })
  const found = await Promise.all(searches.map(async ({ query, paperUid }) => (await findPassages(query, paperUid ? { ...scope, paperUid } : scope)).matches))
  return { found, cost }
}

type AgentAnswer = Extract<AgentEvent, { type: 'answer' }> & { graph: GraphData }

type AnswerEvent = Exclude<AgentEvent, { type: 'answer' }> | AgentAnswer
export type AnswerEvents = AsyncGenerator<AnswerEvent>
export type AutoEvent = AnswerEvent | LiteratureAnswer | ChatReply | WebAnswer | NeedsPapers

/** 'choose' lets a small model call decide if the question needs the graph, and which links to open first. */
type UseGraph = boolean | 'choose'

export const answerWithAgent = (
  question: string,
  scope: SearchScope,
  { signal, graph = true }: { signal?: AbortSignal; graph?: UseGraph } = {},
): AnswerEvents =>
  observeAgent('run-research-agent', { input: question, metadata: { ...scope, graph } }, signal, async function* (agent) {
    let recalled = false
    for await (const event of streamAgent(question, scope, graph, signal)) {
      if (event.type === 'calls') recalled ||= event.calls.some((c) => c.tool === MEMORY_TOOL)
      if (event.type === 'answer') {
        // Without a source an answer from the notes looks like a gap in the library, and Auto would search the web for it.
        if (recalled) event.missing = false
        agent.update({ output: recalled ? NOT_SENT : event.content, metadata: { stopped: event.stopped ?? 'finished', cited: describeSources(event.sources) } })
      }
      yield event
    }
  })

/** Compares papers or looks for research gaps. The trace gets titles, pages and counts, because the notes repeat the papers. */
export const answerWithPaperTask = (task: PaperTask, request: string, papers: TaskPaper[], { signal }: { signal?: AbortSignal } = {}): AnswerEvents =>
  observeAgent(`run-${task}-task`, { input: request, metadata: { papers: papers.map((p) => p.title) } }, signal, async function* (agent) {
    const { queries, passagesPerQuery, openingPassages } = TASKS[task]
    let vectors: Promise<number[][]> | undefined
    const run = runPaperTask({
      task,
      request,
      papers,
      findPassages: async (paper, topic) => {
        vectors ??= embed(topic ? [...queries, topic] : queries) // The same for every paper.
        const all = await vectors
        const opening = Array.from({ length: openingPassages }, (_, i) => chunkUid(paper.uid, i))
        const found = await Promise.all([
          searchChunks(all[0] as number[], { chunkUids: opening }, openingPassages),
          ...all.map((vector) => searchChunks(vector, { paperUid: paper.uid }, passagesPerQuery)),
        ])
        const unique = new Map(found.flat().map(({ uid, score, ...passage }) => [uid, { id: uid, ...passage }]))
        return [...unique.values()].sort((a, b) => a.page - b.page)
      },
      generate: (name, system, user, { think }) => generate(name, system, user, { json: true, think, signal }),
      signal,
    })
    for await (const event of run) {
      if (event.type !== 'answer') yield event
      else {
        agent.update({ output: { cited: describeSources(event.sources) } })
        yield { ...event, graph: await readEvidenceGraph(event.sources.map((s) => s.id)) }
      }
    }
  })

/** Auto could not tell which papers the user means, so nothing was answered. */
export interface NeedsPapers {
  type: 'needs_papers'
  task: PaperTask
  papers: TaskPaper[]
}

const ROUTE_STEP = 'route'
const REROUTE_STEP = 'reroute'

/** Lets a model choose the mode, then answers exactly as that mode does. The choice and the answer are separate traces. */
export async function* answerAutomatically(question: string, scope: SearchScope, { signal, chatUid, mayUseWeb = true }: { signal?: AbortSignal; chatUid?: string | null; mayUseWeb?: boolean } = {}): AsyncGenerator<AutoEvent> {
  const earlier = await recentQuestions(chatUid, scope.libraryUid)
  const papers = (await listPapers(scope)).filter((p) => p.status === 'indexed')
  const { mode, named, language, cost } = await startActiveObservation('choose-mode', async (chain) => {
    chain.update({ input: question, metadata: { ...scope } })
    const route = await chooseRoute({ question, papers, earlier, nameLanguage: (text) => nameLanguage(text, signal), generate: (system, user) => generate('pick-mode', system, user, { json: true, signal }) })
    chain.update({ output: { mode: route.mode, papers: route.named.map((p) => p.title) } })
    return route
  }, { asType: 'chain' })

  const forTask = isPaperTask(mode) ? { task: mode, ...papersForTask(mode, named, papers) } : null
  if (forTask && !forTask.ready) {
    yield { type: 'needs_papers', task: forTask.task, papers: forTask.papers }
    return
  }
  yield* showChoice(ROUTE_STEP, mode)

  const search = () => papers.length > 0 ? quickEvents(question, scope, language, signal) : answerWithAgent(question, scope, { signal })
  const run = (): AsyncGenerator<AnswerEvent | LiteratureAnswer | ChatReply> => {
    if (forTask) return answerWithPaperTask(forTask.task, question, forTask.papers, { signal })
    if (mode === 'quick') return search()
    if (mode === 'literature') return suggestPapers(question, scope, { signal, language })
    if (mode === 'chat') return chatEvents(question, language, papers.length, search, signal)
    return answerWithAgent(question, scope, { signal })
  }
  // A question about a certain paper has no answer on the web. Compare, Gaps and the others never set `missing`.
  const mayExplain = mayUseWeb && named.length === 0 && !scope.paperUid
  for await (const event of run()) {
    if (event.type !== 'answer') yield event
    else {
      const answer = { ...event, cost: event.cost + cost }
      if (mayExplain && answer.missing && !('kind' in answer)) yield* explainInstead(question, language, answer, signal)
      else yield answer
    }
  }
}

async function* showChoice(id: string, mode: Mode): AsyncGenerator<AnswerEvent> {
  yield { type: 'calls', calls: [{ id, tool: 'choose_mode', input: mode }] }
  yield { type: 'results', results: [{ id, found: 1, added: 1 }] }
}

const WEB_STEP = 'web'

/** Explains a topic from the web instead of only saying that the library lacks it. If that fails, the step shows why and the first answer stays. */
async function* explainInstead(question: string, language: string, answer: AgentAnswer, signal?: AbortSignal): AsyncGenerator<AnswerEvent | WebAnswer> {
  yield { type: 'calls', calls: [{ id: WEB_STEP, tool: 'search_web', input: question }] }
  try {
    const { explanation, cost } = await explainFromWeb({
      question, language, generate: (system, user) => generate('explain-from-web', system, user, { web: true, signal }),
    })
    const found = explanation?.sources.length ?? 0
    yield { type: 'results', results: [{ id: WEB_STEP, found, added: found }] }
    const total = { ...answer, cost: answer.cost + cost }
    yield explanation ? { ...total, ...explanation, kind: 'web', graph: { nodes: [], edges: [] } } : total
  } catch (error) {
    if (signal?.aborted || !(error instanceof LLMError || (error instanceof Error && error.name === 'TimeoutError'))) throw error
    yield { type: 'results', results: [{ id: WEB_STEP, found: 0, added: 0, error: `Web search failed: ${error.message}` }] }
    yield answer
  }
}

// Told only to use the language of the question, the model answered 4 in 100 questions in Chinese.
async function* quickEvents(question: string, scope: SearchScope, language: string, signal?: AbortSignal): AnswerEvents {
  const { sources, ...answer } = await answerQuestion(question, scope, { signal, language })
  yield { type: 'answer', ...answer, sources: numberSources(sources), stopped: null }
}

async function* chatEvents(message: string, language: string, papers: number, search: () => AnswerEvents, signal?: AbortSignal): AsyncGenerator<AnswerEvent | ChatReply> {
  const { answer, cost } = await startActiveObservation('reply-to-chat', async (chain) => {
    chain.update({ input: message })
    const reply = await replyToChat({ message, language, papers, generate: (system, user) => generate('write-chat-reply', system, user, { signal }) })
    chain.update({ output: reply.answer?.content ?? 'needs a search' })
    return reply
  }, { asType: 'chain' })
  if (answer) {
    yield answer
    return
  }
  yield* showChoice(REROUTE_STEP, 'quick')
  for await (const event of search()) yield event.type === 'answer' ? { ...event, cost: event.cost + cost } : event
}

export const numberSources = (sources: Source[]) => sources.map(({ uid, ...source }, i) => ({ ...source, id: uid, number: i + 1 }))

const PLAN_STEP = 'plan'

async function* streamAgent(question: string, scope: SearchScope, useGraph: UseGraph, signal?: AbortSignal): AnswerEvents {
  const papers = (await listPapers(scope)).filter((p) => p.status === 'indexed')
  if (papers.length === 0) {
    yield { type: 'answer', content: EMPTY_LIBRARY, sources: [], cost: 0, stopped: null, missing: true, graph: { nodes: [], edges: [] } }
    return
  }
  const plan = useGraph === 'choose'
    ? await planSearch({ question, generate: (system, user) => generate('plan-search', system, user, { json: true, signal }) })
    : null
  if (plan) {
    yield { type: 'calls', calls: [{ id: PLAN_STEP, tool: 'plan_search', input: plan.kind }] }
    yield { type: 'results', results: [{ id: PLAN_STEP, found: 1, added: 1 }] }
  }
  const run = runAgent({
    question,
    paperTitles: papers.slice(0, 50).map((p) => p.title),
    tools: createTools(scope, { graph: plan ? plan.kind !== 'text' : useGraph === true }),
    callModel,
    // The model tends to search for its own keywords, which can miss what the question itself finds.
    firstCalls: [
      { name: 'search_papers', args: { query: question.slice(0, MAX_QUERY) } },
      ...(plan?.links ?? []).map((link) => ({ name: 'follow_links', args: link })),
    ],
    limits: { rounds: env.agentMaxRounds, cost: env.agentMaxCostUsd },
    signal,
  })
  for await (const event of run) {
    if (event.type !== 'answer') yield event
    else yield { ...event, cost: event.cost + (plan?.cost ?? 0), graph: await readEvidenceGraph(event.sources.filter((s) => s.paperUid).map((s) => s.id)) }
  }
}
