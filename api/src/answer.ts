import { type LangfuseAgent, startActiveObservation } from '@langfuse/tracing'
import { type AgentEvent, FACTS_RULE, FINISH_PROMPT, FOCUS_RULE, HISTORY_RULE, SYSTEM_PROMPT, runAgent } from './agent'
import { callModel } from './agent-model'
import { type ClarifyAnswer, type PlanAnswer, answerWithPlan } from './answer-plan'
import { writeAnswer } from './answer-writer'
import { recentQuestions } from './chats'
import { type NeedsPapers, runComparison } from './compare'
import { embed } from './embeddings'
import { env } from './env'
import type { History } from './follow-up'
import { GAP_QUERIES, LIMITATIONS_QUERY, findGaps } from './gaps'
import { describeFact, recallFacts } from './graph-memory'
import { openLibrary } from './library-names'
import { type LiteratureAnswer, nameLanguage, suggestPapers } from './literature'
import { LLMError, SHORT_REPLY, generate, searchWeb } from './llm'
import type { Generate, PaperTask, TaskPaper } from './paper-tasks'
import { needsPlan } from './plan'
import { rerank } from './rerank'
import { type Mode, chooseRoute, papersForGaps } from './route'
import { type SearchScope, type Source, findPart, findPassages, listChunkUids, listPapers, searchChunks } from './search'
import { type ChatReply, replyToChat } from './small-talk'
import { mergeParts, splitQuestion } from './split-question'
import { FACTS_STEP, MAX_QUERY, MEMORY_NOTE, MEMORY_TOOL, NOT_SENT, createTools, traceTool } from './tools'
import { describeSources, observeAgent } from './tracing'
import { WEB_RULE, WEB_TOOL, type WebAnswer, createWebTool, explainFromWeb } from './web'

export const EMPTY_LIBRARY = 'There are no indexed papers here yet. Upload a PDF first.'

interface QuickOptions {
  signal?: AbortSignal
  language?: string
  /** The evaluation turns this off to measure plain RAG. */
  split?: boolean
}

const PASSAGES_OF_PARTS = 10
const LIMITATION_PASSAGES = 4
const PASSAGES_PER_GAP_QUERY = 4
const WORK_CANDIDATES = 50
const WORK_PASSAGES = 8
// Taking notes takes 20 to 40 seconds. A paper that takes much longer is left out and named, instead of waiting five minutes for it.
const NOTES_TIMEOUT = 90_000

/** Plain RAG, with one search for each fact the question needs. The app does not use it: the agent took over, and this is what the evaluation compares it with. The passages go to the answer writer. */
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
    return { content: EMPTY_LIBRARY, sources, cost: searchCost, missing: true }
  }

  const { content, missing, cost } = await writeAnswer({
    question,
    passages: sources,
    language,
    generate: (system, user) => generate('generate-answer', system, user, { signal }),
  })
  return { content, sources, cost: cost + searchCost, missing }
}

/** Finds passages for each fact that a question needs. A question about one fact, or a library of one paper, has no parts. */
async function searchParts(question: string, scope: SearchScope, signal?: AbortSignal) {
  const papers = (await listPapers(scope)).filter((p) => p.status === 'indexed')
  if (papers.length < 2) return { found: [], cost: 0 }
  const { searches, cost } = await splitQuestion({ question, papers, generate: (system, user) => generate('split-question', system, user, { json: true, signal }) })
  const found = await Promise.all(searches.map(async ({ query, paperUid }) => (await findPassages(query, paperUid ? { ...scope, paperUid } : scope)).matches))
  return { found, cost }
}

/** `task` marks an answer that the user can keep as a file. `kind` marks one that has only websites as sources. */
type AgentAnswer = Extract<AgentEvent, { type: 'answer' }> & { task?: PaperTask; kind?: 'web' }

type AnswerEvent = Exclude<AgentEvent, { type: 'answer' }> | AgentAnswer
export type AnswerEvents = AsyncGenerator<AnswerEvent>
export type AutoEvent = AnswerEvent | PlanAnswer | ClarifyAnswer | LiteratureAnswer | ChatReply | WebAnswer | NeedsPapers

interface AgentOptions {
  signal?: AbortSignal
  language?: string
  /** The earlier turns of the chat. */
  history?: History
  /** What the user typed. With it, the agent may look up on the web what the papers lack, remembers facts about the user, and a plan may take over. The evaluation leaves it out. */
  typed?: string
  /** False if the question holds words from the papers. A plan sends its own words to the web, not only typed ones. */
  mayUseWeb?: boolean
}

/** Answers with the agent, or with a plan if a few searches could miss a part of the answer. That is decided while the agent already searches, so no answer waits for it. */
export async function* answerWithAgent(question: string, scope: SearchScope, options: AgentOptions = {}): AsyncGenerator<AnswerEvent | PlanAnswer | ClarifyAnswer> {
  const stop = new AbortController()
  const signal = AbortSignal.any([stop.signal, ...(options.signal ? [options.signal] : [])])
  // A plan waits in a project, and has nothing to add for one paper.
  const papers = options.typed && scope.libraryUid && !scope.paperUid ? (await listPapers(scope)).filter((p) => p.status === 'indexed') : []
  let planned = false
  if (papers.length > 1) {
    const choosing = needsPlan({ question, papers, generate: (system, user) => generate('choose-plan', system, user, { json: true, timeout: SHORT_REPLY, signal }) })
    // If this fails, the trace shows it, and the agent answers as it would without the choice.
    choosing.then((needed) => { planned = needed }, () => {})
  }
  try {
    for await (const event of searchWithAgent(question, scope, { ...options, signal })) {
      if (planned && event.type === 'calls') break
      yield event
      if (event.type === 'answer') return
    }
  } finally {
    stop.abort()
  }
  // Only the question goes on. The planner must not see passages, because its words can go to the web.
  // shortcut: the cost of the agent until here is not added, count it when the cost shown must be exact.
  yield* answerWithPlan(question, scope, { signal: options.signal, mayAsk: false, mayUseWeb: options.mayUseWeb })
}

const searchWithAgent = (
  question: string,
  scope: SearchScope,
  { signal, language, typed, history }: AgentOptions,
): AnswerEvents =>
  observeAgent('run-research-agent', { input: question, metadata: { ...scope } }, signal, async function* (agent) {
    let recalled = false
    let isPrivate = history?.isPrivate ?? false
    for await (const event of streamAgent(question, scope, { language, typed, history, signal })) {
      if (event.type === 'calls') {
        recalled ||= event.calls.some((c) => c.tool === MEMORY_TOOL && c.id !== FACTS_STEP.id)
        isPrivate ||= event.calls.some((c) => c.tool === MEMORY_TOOL)
      }
      if (event.type === 'answer') {
        // Without a source an answer from the notes looks like a gap in the library, and Auto would search the web for it.
        if (recalled) event.missing = false
        else if (event.sources.length > 0 && event.sources.every((s) => s.url && !s.paperUid)) Object.assign(event, { kind: 'web', missing: true })
        agent.update({ output: isPrivate ? NOT_SENT : event.content, metadata: { stopped: event.stopped ?? 'finished', cited: describeSources(event.sources) } })
      }
      yield event
    }
  })

/** Looks for research gaps in the papers, and checks them against the whole library. The trace gets titles, pages and counts, because the notes repeat the papers. */
export const answerWithGaps = (request: string, papers: TaskPaper[], { libraryUid, signal }: { libraryUid?: string | null; signal?: AbortSignal } = {}): AnswerEvents =>
  observeAgent('run-gaps-task', { input: request, metadata: { papers: papers.map((p) => p.title) } }, signal, async function* (agent) {
    let vectors: Promise<number[][]> | undefined
    const run = findGaps({
      request,
      papers,
      findPassages: async (paper, topic) => {
        vectors ??= embed(topic ? [...GAP_QUERIES, topic] : GAP_QUERIES) // The same for every paper.
        const all = await vectors
        const found = await Promise.all([
          // A search for limitations often finds the experiments instead of the conclusion that states them.
          searchChunks(all[GAP_QUERIES.indexOf(LIMITATIONS_QUERY)] as number[], { chunkUids: await findPart(paper.uid, 'limitations') }, LIMITATION_PASSAGES),
          ...all.map((vector) => searchChunks(vector, { paperUid: paper.uid }, PASSAGES_PER_GAP_QUERY)),
        ])
        const unique = new Map(found.flat().map(({ uid, score, ...passage }) => [uid, { id: uid, ...passage }]))
        return [...unique.values()].sort((a, b) => a.page - b.page)
      },
      findWork: async (query, except) => {
        const chunkUids = await listChunkUids({ libraryUid }, except)
        if (chunkUids.length === 0) return []
        const [vector] = (await embed([query])) as [number[]]
        const found = await rerank(query, await searchChunks(vector, { chunkUids }, WORK_CANDIDATES), WORK_PASSAGES)
        return found.map(({ uid, score, ...passage }) => ({ id: uid, ...passage }))
      },
      generate: writeNotes(signal),
      signal,
    })
    for await (const event of run) yield event.type === 'answer' ? asTask(event, 'gaps', agent) : event
  })

/** Compares two to five things that the request names, or the picked papers. The trace gets titles and pages, never what the table says. */
export const answerWithComparison = (question: string, scope: SearchScope, { picked, signal }: { picked?: TaskPaper[]; signal?: AbortSignal } = {}): AsyncGenerator<AnswerEvent | NeedsPapers> =>
  observeAgent('run-compare-task', { input: question, metadata: { ...scope, ...(picked && { papers: picked.map((p) => p.title) }) } }, signal, async function* (agent) {
    const [library, all] = await Promise.all([openLibrary(scope), listPapers(scope)])
    const papers = picked ?? all.filter((p) => p.status === 'indexed')
    const run = runComparison({
      question, papers, picked: Boolean(picked),
      openings: async () => papers.map((p) => library.opening(p.uid)),
      locate: library.locate, pages: library.pages, search: library.search,
      generate: writeNotes(signal),
      signal,
    })
    for await (const event of run) yield event.type === 'answer' ? asTask(event, 'compare', agent) : event
  })

const writeNotes = (signal?: AbortSignal): Generate => (name, system, user, { think }) => generate(name, system, user, { json: true, think, timeout: think ? undefined : NOTES_TIMEOUT, signal })

function asTask(event: Extract<AgentEvent, { type: 'answer' }>, task: PaperTask, agent: LangfuseAgent): AgentAnswer {
  agent.update({ output: { cited: describeSources(event.sources) } })
  return { ...event, task }
}

const ROUTE_STEP = 'route'
const REROUTE_STEP = 'reroute'

/** Lets a model choose the mode, then answers exactly as that mode does. The choice and the answer are separate traces. */
export async function* answerAutomatically(question: string, scope: SearchScope, { signal, chatUid, mayUseWeb = true, typed, history }: { signal?: AbortSignal; chatUid?: string | null; mayUseWeb?: boolean; typed?: string; history?: History } = {}): AsyncGenerator<AutoEvent> {
  const earlier = await recentQuestions(chatUid, scope.libraryUid)
  const papers = (await listPapers(scope)).filter((p) => p.status === 'indexed')
  const { mode, named, language, cost, topic } = await startActiveObservation('choose-mode', async (chain) => {
    chain.update({ input: question, metadata: { ...scope } })
    const route = await chooseRoute({ question, papers, earlier, nameLanguage: (text) => nameLanguage(text, signal), generate: (system, user) => generate('pick-mode', system, user, { json: true, timeout: SHORT_REPLY, signal }) })
    chain.update({ output: { mode: route.mode, papers: route.named.map((p) => p.title) } })
    return route
  }, { asType: 'chain' })

  // A review takes minutes and uses credit, so only the user starts it.
  if (mode === 'review') {
    yield { type: 'needs_papers', task: 'review', papers: named, topic }
    return
  }
  const forGaps = mode === 'gaps' ? papersForGaps(named, papers) : null
  if (forGaps && !forGaps.ready) {
    yield { type: 'needs_papers', task: 'gaps', papers: forGaps.papers }
    return
  }
  yield* showChoice(ROUTE_STEP, mode)

  const search = () => answerWithAgent(question, scope, { signal, language, typed, mayUseWeb, history })
  const run = (): AsyncGenerator<AutoEvent> => {
    if (forGaps) return answerWithGaps(question, forGaps.papers, { libraryUid: scope.libraryUid, signal })
    if (mode === 'compare') return answerWithComparison(question, scope, { signal })
    if (mode === 'literature') return suggestPapers(question, scope, { signal, language })
    if (mode === 'chat') return chatEvents(question, language, papers.length, search, signal)
    return search()
  }
  // A question about a certain paper has no answer on the web. A comparison that lacks one side is not explained by one page either.
  const mayExplain = mayUseWeb && mode !== 'compare' && named.length === 0 && !scope.paperUid
  let searchedWeb = false
  for await (const event of run()) {
    if (event.type === 'calls') searchedWeb ||= event.calls.some((c) => c.tool === WEB_TOOL)
    if (event.type !== 'answer') yield event
    else {
      const answer = { ...event, cost: event.cost + cost }
      if (mayExplain && !searchedWeb && answer.missing && !('kind' in answer)) yield* explainInstead(question, language, answer, signal)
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
  yield { type: 'calls', calls: [{ id: WEB_STEP, tool: WEB_TOOL, input: question }] }
  try {
    const { explanation, cost } = await explainFromWeb({
      question, language, generate: (system, user) => generate('explain-from-web', system, user, { web: true, signal }),
    })
    const found = explanation?.sources.length ?? 0
    yield { type: 'results', results: [{ id: WEB_STEP, found, added: found }] }
    const total = { ...answer, cost: answer.cost + cost }
    yield explanation ? { ...total, ...explanation, kind: 'web' } : total
  } catch (error) {
    if (signal?.aborted || !(error instanceof LLMError || (error instanceof Error && error.name === 'TimeoutError'))) throw error
    yield { type: 'results', results: [{ id: WEB_STEP, found: 0, added: 0, error: `Web search failed: ${error.message}` }] }
    yield answer
  }
}

async function* chatEvents(message: string, language: string, papers: number, search: () => ReturnType<typeof answerWithAgent>, signal?: AbortSignal): AsyncGenerator<AutoEvent> {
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
  yield* showChoice(REROUTE_STEP, 'agent')
  for await (const event of search()) yield event.type === 'answer' ? { ...event, cost: event.cost + cost } : event
}

export const numberSources = (sources: Source[]) => sources.map(({ uid, ...source }, i) => ({ ...source, id: uid, number: i + 1 }))

async function* streamAgent(question: string, scope: SearchScope, { language, typed, history, signal }: AgentOptions): AnswerEvents {
  const papers = (await listPapers(scope)).filter((p) => p.status === 'indexed')
  if (papers.length === 0) {
    yield { type: 'answer', content: EMPTY_LIBRARY, sources: [], cost: 0, stopped: null, missing: true }
    return
  }
  const facts = typed && scope.libraryUid ? await recallFacts(question, scope.libraryUid) : []
  // Chat messages reach the traces anyway. Notes never do, and neither may a fact that was read out of one.
  const fromNotes = facts.some((f) => f.fromNote)
  if (facts.length > 0) {
    yield { type: 'calls', calls: [{ id: FACTS_STEP.id, tool: fromNotes ? MEMORY_TOOL : FACTS_STEP.tool, input: '' }] }
    yield { type: 'results', results: [{ id: FACTS_STEP.id, found: facts.length, added: facts.length }] }
  }
  // Last, because the traces leave out everything after MEMORY_NOTE.
  const remembered = facts.length > 0 && [FACTS_RULE, fromNotes ? MEMORY_NOTE : 'What the user told the app before:', ...facts.map(describeFact)].join('\n')
  let webCost = 0
  const web = typed ? [traceTool(createWebTool({ typed, search: searchWeb, addCost: (cost) => { webCost += cost } }))] : []
  const run = runAgent({
    question,
    history: history?.turns,
    privateHistory: history?.isPrivate,
    paperTitles: papers.slice(0, 50).map((p) => p.title),
    tools: [...createTools(scope, fromNotes || history?.isPrivate), ...web],
    prompts: { system: [SYSTEM_PROMPT, typed && WEB_RULE, scope.paperUid && FOCUS_RULE, history?.turns.length && HISTORY_RULE, remembered].filter(Boolean).join('\n'), finish: FINISH_PROMPT },
    callModel,
    // The model tends to search for its own keywords, which can miss what the question itself finds.
    firstCalls: [{ name: 'search_papers', args: { query: question.slice(0, MAX_QUERY) } }],
    limits: { rounds: env.agentMaxRounds, cost: env.agentMaxCostUsd },
    language,
    signal,
  })
  for await (const event of run) {
    if (event.type !== 'answer') yield event
    else yield { ...event, cost: event.cost + webCost }
  }
}
