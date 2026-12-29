import { openapi } from '@elysiajs/openapi'
import { asc, count, desc, eq } from 'drizzle-orm'
import { Elysia, status, t } from 'elysia'
import type { AgentEvent } from './agent'
import { type AutoEvent, answerAutomatically, answerQuestion, answerWithAgent, answerWithComparison, answerWithGaps, numberSources } from './answer'
import { answerKey, findAnswer, mayRemember } from './answer-memory'
import { type ClarifyAnswer, type PlanAnswer, answerWithPlan, papersOfPlan, runSteps } from './answer-plan'
import { bibtexOf } from './bibtex'
import { ArxivError, downloadArxivPdf, isArxivId, isPdf } from './arxiv'
import { citationJson } from './citations'
import { type StoredAnswer, deleteChat, finishPlan, listChats, movePlan, readChat, saveTurn } from './chats'
import { DEFAULT_LIBRARY, db } from './db'
import { EmbeddingError } from './embeddings'
import { RerankError } from './rerank'
import { type CompleteQuestion, chatStep, readInChat } from './follow-up'
import { arxivName, suggestPapers } from './literature'
import { LLMError } from './llm'
import { deleteFact, listFacts, memoryProblem, remember } from './graph-memory'
import { changeNote, deleteNote, markRead, readMemory, saveNote } from './memory'
import { listExperiments, listUnread, readWaitingExperiments, retryExperiments } from './experiments'
import { FileStoreError, deleteFile as deletePdf, readFile as readPdf } from './files'
import { indexPaper, savePaper } from './papers'
import { chunks, libraries, papers } from './schema'
import { TASKS } from './paper-tasks'
import { REVIEW_PAPERS } from './review'
import { runReview, toReviewFile } from './reviews'
import { findProblem } from './plan'
import { acceptSuggestion, changeFile, createFile, deleteFile, findTaskAnswer, keepAnswer, listFiles, readFile, refuseSuggestion, suggestChange } from './project-files'
import { ProposalRefused, answerPart, finishProposal, startProposal, suggestFor } from './proposals'
import { listPaperUids, listPapers } from './search'
import { streamLines } from './stream'
import { checkSettings, clearSettings, describeSettings, saveSettings } from './settings'
import { VectorStoreError, deletePaperVectors } from './vectors'

const MAX_UPLOAD_MB = 50

const findLibrary = async (uid: string) => (await db.select({ id: libraries.id }).from(libraries).where(eq(libraries.uid, uid)))[0]

/** Saves the paper and reads it in the background. */
async function addPaper(libraryId: number, name: string, pdf: Uint8Array) {
  const paper = await savePaper(libraryId, name, pdf)
  indexPaper(paper, pdf).then(readWaitingExperiments).catch((error) => console.error('Could not record the indexing failure:', error))
  return { paper_uid: paper.uid, status: paper.status }
}

const libraryJson = (library: typeof libraries.$inferSelect, paperCount: number) => ({
  id: library.id,
  library_uid: library.uid,
  name: library.name,
  description: library.description,
  paper_count: paperCount,
  created_at: library.createdAt.toISOString(),
})

const libraryRoutes = new Elysia({ prefix: '/api/libraries', tags: ['Libraries'] })
  .get('', async () => {
    const rows = await db
      .select({ library: libraries, paperCount: count(papers.id) })
      .from(libraries)
      .leftJoin(papers, eq(papers.libraryId, libraries.id))
      .groupBy(libraries.id)
      .orderBy(asc(libraries.id))
    return rows.map((r) => libraryJson(r.library, r.paperCount))
  })
  .post(
    '',
    async ({ body }) => {
      const name = body.name.trim()
      if (!name) return status(400, { detail: 'Project name cannot be empty' })
      const uid = `lib_${crypto.randomUUID().replaceAll('-', '').slice(0, 10)}`
      const [library] = await db
        .insert(libraries)
        .values({ uid, name, description: body.description?.trim() ?? '' })
        .returning()
      if (!library) throw new Error('The library was not saved.')
      return libraryJson(library, 0)
    },
    { body: t.Object({ name: t.String({ maxLength: 200 }), description: t.Optional(t.String({ maxLength: 2000 })) }) },
  )
  .delete('/:uid', async ({ params }) => {
    if (params.uid === DEFAULT_LIBRARY) return status(400, { detail: 'The default project cannot be deleted' })
    const removed = await listPaperUids({ libraryUid: params.uid })
    // Qdrant and S3 go first: if one fails, Postgres still lists the papers and the delete can be repeated.
    if (removed.length > 0) {
      await deletePaperVectors(removed)
      await Promise.all(removed.map(deletePdf))
    }
    const deleted = await db.delete(libraries).where(eq(libraries.uid, params.uid)).returning({ id: libraries.id })
    if (deleted.length === 0) return status(404, { detail: 'Project not found' })
    return { deleted: true, library_uid: params.uid, deleted_papers: removed.length }
  })

const paperRoutes = new Elysia({ prefix: '/api/papers', tags: ['Papers'] })
  .get(
    '',
    async ({ query }) => {
      const rows = await db
        .select({ paper: papers, libraryUid: libraries.uid, totalChunks: count(chunks.id) })
        .from(papers)
        .innerJoin(libraries, eq(papers.libraryId, libraries.id))
        .leftJoin(chunks, eq(chunks.paperId, papers.id))
        .where(query.library_uid ? eq(libraries.uid, query.library_uid) : undefined)
        .groupBy(papers.id, libraries.uid)
        .orderBy(desc(papers.id))
      return rows.map(({ paper, libraryUid, totalChunks }) => ({
        id: paper.id,
        paper_uid: paper.uid,
        library_uid: libraryUid,
        title: paper.title,
        authors: '',
        abstract: paper.abstract,
        total_pages: paper.totalPages,
        total_chunks: totalChunks,
        status: paper.status,
        error_message: paper.errorMessage,
        read_at: paper.readAt?.toISOString() ?? null,
        created_at: paper.createdAt.toISOString(),
      }))
    },
    { query: t.Object({ library_uid: t.Optional(t.String()) }) },
  )
  .post(
    '/upload',
    async ({ body }) => {
      const pdf = await body.file.bytes()
      if (!isPdf(pdf)) return status(400, { detail: 'Only PDF files are supported' })
      const library = await findLibrary(body.library_uid ?? DEFAULT_LIBRARY)
      if (!library) return status(404, { detail: 'Project not found' })
      return addPaper(library.id, body.file.name, pdf)
    },
    { body: t.Object({ file: t.File({ maxSize: `${MAX_UPLOAD_MB}m` }), library_uid: t.Optional(t.String()) }) },
  )
  .post(
    '/arxiv',
    async ({ body }) => {
      if (!isArxivId(body.arxiv_id)) return status(400, { detail: 'This is not an arXiv id' })
      const library = await findLibrary(body.library_uid)
      if (!library) return status(404, { detail: 'Project not found' })
      return addPaper(library.id, arxivName(body.arxiv_id), await downloadArxivPdf(body.arxiv_id, MAX_UPLOAD_MB * 1024 * 1024))
    },
    {
      body: t.Object({ arxiv_id: t.String({ maxLength: 40 }), library_uid: t.String() }),
      detail: { description: 'Downloads a paper from arXiv and reads it like an uploaded one.' },
    },
  )
  .get('/:uid/file', async ({ params }) => {
    // The name of the file is built from the stored id, never from the request.
    const [paper] = await db.select({ uid: papers.uid }).from(papers).where(eq(papers.uid, params.uid))
    const file = paper && (await readPdf(paper.uid))
    if (!file) return status(404, { detail: 'The PDF of this paper was not found' })
    return new Response(file, {
      headers: { 'content-type': 'application/pdf', 'content-disposition': 'inline', 'x-content-type-options': 'nosniff' },
    })
  })
  .put(
    '/:uid/read',
    async ({ params, body }) => {
      if (!(await markRead(params.uid, body.read))) return status(404, { detail: 'Paper not found' })
      return { paper_uid: params.uid, read: body.read }
    },
    { body: t.Object({ read: t.Boolean() }), detail: { description: 'Remembers that the user has read this paper, or forgets it.' } },
  )
  .delete('/:uid', async ({ params }) => {
    const [paper] = await db.select({ uid: papers.uid }).from(papers).where(eq(papers.uid, params.uid))
    if (!paper) return status(404, { detail: 'Paper not found' })
    await deletePaperVectors([paper.uid])
    await deletePdf(paper.uid)
    await db.delete(papers).where(eq(papers.uid, paper.uid))
    return { deleted: true, paper_uid: paper.uid }
  })

const memoryRoutes = new Elysia({ prefix: '/api/memory', tags: ['Memory'] })
  .get(
    '',
    async ({ query }) => {
      const [{ notes, read }, facts] = await Promise.all([readMemory(query.library_uid), listFacts(query.library_uid)])
      return {
        notes: notes.map((n) => ({ note_uid: n.uid, text: n.text, question: n.question, paper_uids: n.papers, created_at: n.createdAt.toISOString() })),
        read,
        facts: facts.map((f) => ({
          fact_uid: f.uid, text: f.text, subject: f.subject, relation: f.relation, object: f.object, chat_uid: f.chatUid, from_note: f.fromNote,
          valid_at: f.validAt.toISOString(), invalid_at: f.invalidAt?.toISOString() ?? null,
        })),
        problem: memoryProblem(query.library_uid),
      }
    },
    {
      query: t.Object({ library_uid: t.String() }),
      detail: { description: 'What the user noted and read in a library, and the facts that a model read out of their messages and notes. A fact with `invalid_at` was replaced by a newer one. `problem` says why the last message could not be read.' },
    },
  )
  .post(
    '/notes',
    async ({ body }) => {
      const text = body.text.trim()
      if (!text) return status(400, { detail: 'A note cannot be empty' })
      const library = await findLibrary(body.library_uid)
      if (!library) return status(404, { detail: 'Project not found' })
      const uid = await saveNote({ libraryUid: body.library_uid, text, question: body.question?.trim() || null, paperUids: body.paper_uids })
      if (!uid) return status(400, { detail: 'Some of these papers are not in this project' })
      return { note_uid: uid }
    },
    {
      body: t.Object({
        library_uid: t.String(),
        text: t.String({ maxLength: 2000 }),
        question: t.Optional(t.Nullable(t.String({ maxLength: 4000 }))),
        paper_uids: t.Array(t.String(), { maxItems: 20 }),
      }),
    },
  )
  .put(
    '/notes/:uid',
    async ({ params, body }) => {
      const text = body.text.trim()
      if (!text) return status(400, { detail: 'A note cannot be empty' })
      if (!(await changeNote(params.uid, text))) return status(404, { detail: 'Note not found' })
      return { note_uid: params.uid }
    },
    { body: t.Object({ text: t.String({ maxLength: 2000 }) }) },
  )
  .delete('/notes/:uid', async ({ params }) => {
    if (!(await deleteNote(params.uid))) return status(404, { detail: 'Note not found' })
    return { deleted: true, note_uid: params.uid }
  })
  .delete('/facts/:uid', async ({ params }) => {
    if (!(await deleteFact(params.uid))) return status(404, { detail: 'Fact not found' })
    return { deleted: true, fact_uid: params.uid }
  })

const chatBody = t.Object({
  message: t.String({ minLength: 1, maxLength: 4000 }),
  library_uid: t.Optional(t.Nullable(t.String())),
  paper_uid: t.Optional(t.Nullable(t.String())),
  chat_uid: t.Optional(t.Nullable(t.String())),
})

// Only these modes answer from memory.
const questionBody = t.Composite([chatBody, t.Object({ fresh: t.Optional(t.Boolean({ description: 'Search again, also if this question was answered before.' })) })])

type ChatTurn = Pick<typeof chatBody.static, 'message' | 'library_uid' | 'chat_uid'>

async function withChat(body: ChatTurn, answer: StoredAnswer, memoryKey?: string | null) {
  const library = body.library_uid && 'task' in answer ? await findLibrary(body.library_uid) : null
  const kept = { ...answer, ...(library && { file_uid: await keepAnswer(library.id, body.message, answer) }) }
  const saved = await saveTurn({ libraryUid: body.library_uid, chatUid: body.chat_uid, question: body.message, answer: kept, memoryKey })
  // A remembered answer means that the same message was read before.
  if (saved && body.library_uid && !answer.remembered_at) remember({ libraryUid: body.library_uid, text: body.message, turnId: saved.turnId })
  return { ...kept, chat_uid: saved?.chatUid ?? null }
}

type StepEvent = Exclude<AgentEvent, { type: 'answer' }>

function addToSteps(steps: { id: string }[], event: StepEvent) {
  if (event.type === 'calls') return [...steps, ...event.calls]
  const results = new Map(event.results.map((r) => [r.id, r]))
  return steps.map((s) => ({ ...s, ...results.get(s.id) }))
}

function describeError(error: unknown): { status: number; detail: string } {
  if (error instanceof LLMError || error instanceof EmbeddingError || error instanceof RerankError || error instanceof ArxivError) return { status: 502, detail: error.message }
  if (error instanceof ProposalRefused) return { status: 409, detail: error.message }
  if (error instanceof VectorStoreError) return { status: 503, detail: 'The vector database (Qdrant) is not available' }
  if (error instanceof FileStoreError) return { status: 503, detail: 'The PDF storage (S3) is not available' }
  return { status: 500, detail: 'Internal server error' }
}

interface RememberedAnswer {
  type: 'remembered'
  answer: StoredAnswer
  cost: number
}

type ChatEvent = AutoEvent | PlanAnswer | ClarifyAnswer | RememberedAnswer

type ReadMessage = Awaited<ReturnType<typeof readInChat>>

const readMessage = (body: ChatTurn, signal?: AbortSignal) => readInChat(body.message, { chatUid: body.chat_uid, libraryUid: body.library_uid }, signal)

/** A completed question can hold words from the papers. What the user typed never does. */
const wordsForWeb = (body: ChatTurn, read: CompleteQuestion) => (read.mayUseWeb ? `${body.message} ${read.question}` : body.message)

/** Completes a follow-up such as "and the newest version?" from the chat, shows how it was understood, and then answers it. */
async function* answerInChat(body: ChatTurn, signal: AbortSignal, answer: (read: ReadMessage) => AsyncGenerator<ChatEvent>): AsyncGenerator<ChatEvent> {
  const read = await readMessage(body, signal)
  if (read.changed) {
    const step = chatStep(read.question)
    yield { type: 'calls', calls: [step] }
    yield { type: 'results', results: [{ id: step.id, found: 1, added: 1 }] }
  }
  for await (const event of answer(read)) yield event.type === 'answer' || event.type === 'remembered' ? { ...event, cost: event.cost + read.cost } : event
}

const streamEvents = (body: ChatTurn, request: Request, answer: (signal: AbortSignal) => AsyncGenerator<ChatEvent>) =>
  streamAndSave(request, answer, (shown) => withChat(body, shown))

/** Looks for an earlier answer to the same question about the same papers before `answer` runs. */
const streamRemembered = (body: typeof questionBody.static, request: Request, mode: 'auto' | 'agent', answer: (read: ReadMessage, signal: AbortSignal) => AsyncGenerator<ChatEvent>) => {
  let key: string | null = null
  let hasHistory = false
  return streamAndSave(
    request,
    (signal) => answerInChat(body, signal, async function* (read) {
      hasHistory = read.history.turns.length > 0
      key = await answerKey({ question: read.question, mode, libraryUid: body.library_uid, paperUid: body.paper_uid })
      const known = key && !body.fresh ? await findAnswer(key) : null
      if (known) yield { type: 'remembered', answer: known, cost: 0 }
      else yield* answer(read, signal)
    }),
    // The copy of a remembered answer gets no key, or it would never grow old. An answer that saw a chat can depend on it.
    (shown) => withChat(body, shown, !hasHistory && !shown.remembered_at && mayRemember(shown) ? key : null),
  )
}

/** Sends the steps of an answer, and then the answer as it was saved. */
const streamAndSave = (request: Request, answer: (signal: AbortSignal) => AsyncGenerator<ChatEvent>, save: (answer: StoredAnswer) => Promise<object>) =>
  streamLines(request, async function* (signal) {
    let steps: { id: string }[] = []
    for await (const event of answer(signal)) {
      if (event.type === 'needs_papers') {
        yield { type: event.type, task: event.task, paper_uids: event.papers.map((p) => p.uid), topic: event.topic }
      } else if (event.type === 'remembered') {
        yield { type: 'answer', ...(await save({ ...event.answer, steps, cost: event.cost, remembered_at: event.answer.created_at, created_at: new Date().toISOString() })) }
      } else if (event.type !== 'answer') {
        steps = addToSteps(steps, event)
        yield event
      } else {
        const { type, sources, ...answer } = event
        const shown = { ...answer, role: 'assistant' as const, citations: sources.map(citationJson), steps, created_at: new Date().toISOString() }
        yield { type, ...(await save(shown)) }
      }
    }
  }, (error) => describeError(error).detail)

/** The chosen papers, or why this choice cannot be read. */
async function pickPapers(libraryUid: string, uids: string[], { min, max }: { min: number; max: number }) {
  const indexed = (await listPapers({ libraryUid })).filter((p) => p.status === 'indexed')
  const wanted = [...new Set(uids)]
  const papers = wanted.flatMap((uid) => indexed.find((p) => p.uid === uid) ?? [])
  if (papers.length < wanted.length) return { papers, problem: 'Some of these papers are not ready or not in this project' }
  if (papers.length < min || papers.length > max) return { papers, problem: `Choose ${min} to ${max} papers for this task` }
  return { papers, problem: null }
}

const chatRoutes = new Elysia({ prefix: '/api/chat', tags: ['Chat'] })
  .post(
    '/message',
    async ({ body }) => {
      const read = await readMessage(body)
      const { content, sources, missing } = await answerQuestion(read.question, {
        libraryUid: body.library_uid,
        paperUid: body.paper_uid,
      })
      return withChat(body, {
        role: 'assistant',
        content,
        citations: numberSources(sources).map(citationJson),
        missing,
        ...(read.changed && { steps: [{ ...chatStep(read.question), found: 1, added: 1 }] }),
        created_at: new Date().toISOString(),
      })
    },
    { body: chatBody, detail: { description: 'Plain RAG in one reply, without the agent. The frontend does not use it. It is the baseline of the evaluation.' } },
  )
  .post(
    '/auto',
    ({ body, request }) => {
      const scope = { libraryUid: body.library_uid, paperUid: body.paper_uid }
      return streamRemembered(body, request, 'auto', (read, signal) => answerAutomatically(read.question, scope, { signal, chatUid: body.chat_uid, mayUseWeb: read.mayUseWeb, typed: wordsForWeb(body, read), history: read.history }))
    },
    {
      body: questionBody,
      detail: {
        description: 'Chooses agent, compare, gaps, literature or chat for the question and streams the events of `/api/chat/agent`. The call `choose_mode` names the choice. If the message was completed from the chat, `read_chat` comes first and holds the full question. When the library does not cover the topic, the answer has `kind: "web"` and explains it from web pages. Ends with `needs_papers` instead of an answer when the user has to pick the papers first, and always when they ask for a literature review.',
      },
    },
  )
  .post(
    '/agent',
    ({ body, request }) => {
      const scope = { libraryUid: body.library_uid, paperUid: body.paper_uid }
      return streamRemembered(body, request, 'agent', (read, signal) => answerWithAgent(read.question, scope, { signal, typed: wordsForWeb(body, read), mayUseWeb: read.mayUseWeb, history: read.history }))
    },
    {
      body: questionBody,
      detail: {
        description: 'Streams one JSON object per line: `calls` and `results` for each round of tools, then `answer` or `error`. If the same question was answered before and the papers are still the same, only that answer comes, with `remembered_at`. `fresh` searches again.',
      },
    },
  )
  .post(
    '/literature',
    ({ body, request }) => streamEvents(body, request, (signal) => answerInChat(body, signal, (read) => suggestPapers(read.question, { libraryUid: body.library_uid }, { signal }))),
    {
      body: chatBody,
      detail: {
        description: 'Suggests papers on arXiv for a question, without answering it. Streams the events of `/api/chat/agent`. The answer has `kind: "literature"`, and each citation is one paper with a `reason`.',
      },
    },
  )
  .post(
    '/task',
    async ({ body, request }) => {
      const isOpen = body.task === 'compare' && body.paper_uids.length === 0
      const { papers, problem } = isOpen ? { papers: undefined, problem: null } : await pickPapers(body.library_uid, body.paper_uids, TASKS[body.task].papers)
      if (problem) return status(400, { detail: problem })
      return streamEvents(body, request, (signal) => (body.task === 'gaps' && papers ? answerWithGaps(body.message, papers, { libraryUid: body.library_uid, signal }) : answerWithComparison(body.message, { libraryUid: body.library_uid }, { picked: papers, signal })))
    },
    {
      body: t.Object({
        task: t.Union([t.Literal('compare'), t.Literal('gaps')]),
        message: t.String({ minLength: 1, maxLength: 4000 }),
        library_uid: t.String(),
        paper_uids: t.Array(t.String(), { maxItems: 100 }),
        chat_uid: t.Optional(t.Nullable(t.String())),
      }),
      detail: { description: 'Looks for research gaps in the chosen papers, or compares two to five things. Without `paper_uids`, `compare` takes the things from the message, and sends only `needs_papers` if the message names none. Streams the same events as `/api/chat/agent`.' },
    },
  )

const planRoutes = new Elysia({ prefix: '/api/chat/plan', tags: ['Chat'] })
  .post(
    '',
    ({ body, request }) => {
      const scope = { libraryUid: body.library_uid, paperUid: body.paper_uid }
      return streamEvents(body, request, (signal) => answerInChat(body, signal, (read) => answerWithPlan(read.question, scope, { signal, mayAsk: body.may_ask, mayUseWeb: read.mayUseWeb })))
    },
    {
      // A plan is kept in a chat until it is approved, and a chat needs a library.
      body: t.Composite([t.Omit(chatBody, ['library_uid']), t.Object({ library_uid: t.String(), may_ask: t.Optional(t.Boolean()) })]),
      detail: {
        description: 'Writes a plan and runs it. If the plan searches the web or reads many papers, nothing runs yet: the answer has `kind: "plan"` and waits for `/run` or `/cancel`. If the question has several meanings, the answer has `kind: "clarify"` with `options`.',
      },
    },
  )
  .post(
    '/run',
    async ({ body, request }) => {
      const claimed = await movePlan(body.plan_uid, 'waiting', 'running')
      if (!claimed) return status(409, { detail: 'This plan is running, was cancelled, or is no longer there' })
      const { plan, libraryUid, chatUid } = claimed
      const release = () => movePlan(plan.uid, 'running', 'waiting')
      const steps = body.steps.map((s) => ({ ...s, query: s.query.trim(), paper_uid: s.paper_uid ?? null, from: s.from ?? null }))
      const papers = await papersOfPlan(plan, libraryUid).catch(async (error) => {
        await release()
        throw error
      })
      const problem = papers.length === 0 ? 'The papers of this plan are gone' : findProblem(steps, papers)
      if (problem) {
        await release()
        return status(400, { detail: problem })
      }
      const planned = typeof claimed.cost === 'number' ? claimed.cost : 0
      const before = Array.isArray(claimed.steps) ? claimed.steps : []
      async function* run(signal: AbortSignal) {
        let finished = false
        try {
          for await (const event of runSteps(plan.question, plan.language, steps, papers, { libraryUid, paperUid: plan.paper_uid }, signal)) {
            yield event.type === 'answer' ? { ...event, cost: event.cost + planned } : event
          }
          finished = true
        } finally {
          // Stopped or failed: the user can start the same plan again.
          if (!finished) await release()
        }
      }
      return streamAndSave(request, run, async (answer) => {
        const shown = { ...answer, steps: [...before, ...(answer.steps as object[])], plan: { ...plan, steps, status: 'done' } }
        await finishPlan(plan.uid, shown)
        return { ...shown, chat_uid: chatUid }
      })
    },
    {
      body: t.Object({
        plan_uid: t.String({ maxLength: 60 }),
        steps: t.Array(t.Object({
          id: t.String({ maxLength: 20 }),
          do: t.Union([t.Literal('search'), t.Literal('check_all'), t.Literal('search_each'), t.Literal('web')]),
          query: t.String({ maxLength: 300 }),
          paper_uid: t.Optional(t.Nullable(t.String())),
          from: t.Optional(t.Nullable(t.String())),
        }), { maxItems: 20 }),
      }),
      detail: { description: 'Runs an approved plan with the steps as the user left them. Streams the events of `/api/chat/agent`, and the answer takes the place of the plan in the chat.' },
    },
  )
  .post(
    '/cancel',
    async ({ body }) => {
      if (!(await movePlan(body.plan_uid, 'waiting', 'cancelled'))) return status(409, { detail: 'This plan is no longer waiting' })
      return { cancelled: true, plan_uid: body.plan_uid }
    },
    { body: t.Object({ plan_uid: t.String({ maxLength: 60 }) }) },
  )

const experimentRoutes = new Elysia({ prefix: '/api/experiments', tags: ['Papers'] })
  .get(
    '',
    async ({ query }) => {
      const [rows, unread] = await Promise.all([listExperiments(query.library_uid), listUnread(query.library_uid)])
      return {
        experiments: rows.map((r) => ({ paper_uid: r.paperUid, title: r.title, chunk_uid: r.chunkUid, page_number: r.page, method: r.method, dataset: r.dataset, baselines: r.baselines, metrics: r.metrics, quote: r.quote })),
        waiting: unread.filter((p) => p.status === 'waiting').length,
        failed: unread.filter((p) => p.status === 'failed').map((p) => ({ paper_uid: p.uid, title: p.title, error: p.error })),
      }
    },
    { query: t.Object({ library_uid: t.String() }), detail: { description: 'What the papers of a library tested: method, dataset, baselines and scores, each with its page. A paper is read in the background after it was indexed.' } },
  )
  .post(
    '/retry',
    async ({ body }) => ((await retryExperiments(body.library_uid)) ? { retrying: true } : status(404, { detail: 'Project not found' })),
    { body: t.Object({ library_uid: t.String() }), detail: { description: 'Reads the papers again whose experiments could not be read.' } },
  )

const partName = t.Union([t.Literal('question'), t.Literal('hypothesis'), t.Literal('method'), t.Literal('evaluation'), t.Literal('limits')])

const proposalRoutes = new Elysia({ prefix: '/api/proposals', tags: ['Chat'] })
  .post(
    '',
    async ({ body }) => {
      const idea = body.idea.trim()
      if (!idea) return status(400, { detail: 'Pick a gap or write your idea' })
      return startProposal({ libraryUid: body.library_uid, chatUid: body.chat_uid, idea, fileUid: body.file_uid })
    },
    {
      body: t.Object({ library_uid: t.String(), idea: t.String({ minLength: 1, maxLength: 4000 }), file_uid: t.Optional(t.Nullable(t.String())), chat_uid: t.Optional(t.Nullable(t.String())) }),
      detail: { description: 'Starts a research plan in the chat, from an idea or from a gap in the file `file_uid`. Returns the answer of the chat, with `proposal`.' },
    },
  )
  .post(
    '/:uid/suggest',
    ({ params, body }) => suggestFor(params.uid, body.part),
    {
      body: t.Object({ part: t.Union([t.Literal('question'), t.Literal('hypothesis'), t.Literal('method'), t.Literal('evaluation')]) }),
      detail: { description: 'Lets the AI suggest options for one part. Only the user knows the limits, so there is nothing to suggest for them.' },
    },
  )
  .put(
    '/:uid/answers/:part',
    ({ params, body }) => answerPart(params.uid, params.part, body),
    {
      params: t.Object({ uid: t.String(), part: partName }),
      body: t.Object({ text: t.Nullable(t.String({ maxLength: 2000 })), suggestion: t.Optional(t.Nullable(t.Integer({ minimum: 0 }))) }),
      detail: { description: 'Keeps the answer to one part. `suggestion` is the place of a suggested option. Without text, the part is not decided yet, which only the question may not be.' },
    },
  )
  .post('/:uid/write', ({ params }) => finishProposal(params.uid), {
    detail: { description: 'Writes the plan when every part has an answer, and saves it as a file. `file_uid` in the answer names it.' },
  })

const historyRoutes = new Elysia({ prefix: '/api/chats', tags: ['Chat'] })
  .get(
    '',
    async ({ query }) =>
      (await listChats(query.library_uid)).map((c) => ({ chat_uid: c.uid, title: c.title, updated_at: c.updatedAt.toISOString() })),
    { query: t.Object({ library_uid: t.String() }) },
  )
  .get('/:uid', async ({ params }) => {
    const chat = await readChat(params.uid)
    if (!chat) return status(404, { detail: 'Chat not found' })
    return {
      chat_uid: chat.uid,
      library_uid: chat.libraryUid,
      title: chat.title,
      messages: chat.turns.flatMap((turn) => [
        { role: 'user', content: turn.question, created_at: turn.createdAt.toISOString() },
        turn.answer,
      ]),
    }
  })
  .delete('/:uid', async ({ params }) => {
    if (!(await deleteChat(params.uid))) return status(404, { detail: 'Chat not found' })
    return { deleted: true, chat_uid: params.uid }
  })

const fileJson = (file: NonNullable<Awaited<ReturnType<typeof readFile>>>) => ({
  file_uid: file.uid,
  library_uid: file.libraryUid,
  kind: file.kind,
  title: file.title,
  content: file.content,
  blocks: file.blocks.map((b) => ({ text: b.text, by_hand: b.byHand })),
  citations: file.sources,
  review: file.review,
  suggestion: file.suggestion && { ...file.suggestion, citations: [...file.sources, ...file.suggestion.added] },
  version: file.version,
  created_at: file.createdAt.toISOString(),
  updated_at: file.updatedAt.toISOString(),
})

const SUGGESTION_GONE = 'This suggestion is no longer there'
const CHANGED_ELSEWHERE = 'This file was changed in the meantime. Open it again to see the newest text'

const showFile = async (uid: string) => {
  const file = await readFile(uid)
  return file ? fileJson(file) : status(404, { detail: 'File not found' })
}

const fileRoutes = new Elysia({ prefix: '/api/files', tags: ['Files'] })
  .get(
    '',
    async ({ query }) => (await listFiles(query.library_uid)).map((f) => ({ file_uid: f.uid, kind: f.kind, title: f.title, updated_at: f.updatedAt.toISOString() })),
    { query: t.Object({ library_uid: t.String() }) },
  )
  .post(
    '',
    async ({ body }) => {
      const found = await findTaskAnswer(body.chat_uid, body.created_at)
      if (!found) return status(404, { detail: 'This answer is no longer in the chat' })
      const uid = await keepAnswer(found.libraryId, found.question, found.answer)
      return uid ? showFile(uid) : status(400, { detail: 'Only a comparison or a list of gaps can be saved as a file' })
    },
    {
      body: t.Object({ chat_uid: t.String(), created_at: t.String({ maxLength: 40 }) }),
      detail: { description: 'Keeps a saved answer of Compare or Gaps as a file. New answers are kept without this, and have a `file_uid`. The answer is named by its chat and its time, and its text is read from the chat.' },
    },
  )
  .post(
    '/review',
    async ({ body, request }) => {
      const topic = body.topic.trim()
      if (!topic) return status(400, { detail: 'Name the topic of the review' })
      const { papers, problem } = await pickPapers(body.library_uid, body.paper_uids, REVIEW_PAPERS)
      if (problem) return status(400, { detail: problem })
      const library = await findLibrary(body.library_uid)
      if (!library) return status(404, { detail: 'Project not found' })
      const included = (await Promise.all([...new Set(body.file_uids)].map(readFile))).filter((f) => f !== null)
      if (included.length < new Set(body.file_uids).size || included.some((f) => f.libraryUid !== body.library_uid || f.kind === 'review' || f.kind === 'proposal')) {
        return status(400, { detail: 'Only comparisons and gaps saved in this project can go into a review' })
      }
      return streamLines(request, async function* (signal) {
        let steps: { id: string }[] = []
        for await (const event of runReview(topic, papers, { signal })) {
          if (event.type !== 'review') {
            steps = addToSteps(steps, event)
            yield event
            continue
          }
          const { file, checked, short } = toReviewFile(topic, event.review, included)
          const answer = {
            role: 'assistant' as const, kind: 'review', ...short, steps, cost: event.review.cost,
            file_uid: await createFile({ ...file, libraryId: library.id }, checked),
            created_at: new Date().toISOString(),
          }
          yield { type: 'answer', ...(await withChat({ message: topic, library_uid: body.library_uid, chat_uid: body.chat_uid }, answer)) }
        }
      }, (error) => describeError(error).detail)
    },
    {
      body: t.Object({
        library_uid: t.String(),
        topic: t.String({ minLength: 1, maxLength: 300 }),
        paper_uids: t.Array(t.String(), { maxItems: 100 }),
        file_uids: t.Optional(t.Array(t.String(), { maxItems: 10 })),
        chat_uid: t.Optional(t.Nullable(t.String())),
      }),
      detail: { description: 'Writes a literature review of the chosen papers on one topic and saves it as a file. The comparisons and gaps named in `file_uids` become sections of it, unchanged. Streams the same events as `/api/chat/agent`. The answer has `kind: "review"` and holds only the summary, and `file_uid` names the file.' },
    },
  )
  .get('/:uid', ({ params }) => showFile(params.uid))
  .get('/:uid/bibtex', async ({ params }) => {
    const file = await readFile(params.uid)
    return file ? { bibtex: await bibtexOf(file.sources) } : status(404, { detail: 'File not found' })
  }, { detail: { description: 'The papers that a file cites, as BibTeX. Their titles are sent to arXiv, which knows the authors and the year. A paper that is not there gets an entry with only its title and a note.' } })
  .put(
    '/:uid',
    async ({ params, body: { version, ...body } }) => {
      const title = body.title?.trim()
      const content = body.content?.replace(/\r\n/g, '\n').trim()
      if (title === '' || content === '') return status(400, { detail: 'A file needs a title and a text' })
      if (!(await readFile(params.uid))) return status(404, { detail: 'File not found' })
      if (!(await changeFile(params.uid, version, { title, content }))) return status(409, { detail: CHANGED_ELSEWHERE })
      return showFile(params.uid)
    },
    {
      body: t.Object({ version: t.Integer(), title: t.Optional(t.String({ maxLength: 300 })), content: t.Optional(t.String({ maxLength: 200_000 })) }),
      detail: { description: 'Changes the title or the text by hand. `version` is the one that was read. If the file has a newer one, nothing is changed and the status is 409.' },
    },
  )
  .post(
    '/:uid/suggest',
    async ({ params, body, request }) => {
      const file = await readFile(params.uid)
      if (!file) return status(404, { detail: 'File not found' })
      if (file.version !== body.version) return status(409, { detail: CHANGED_ELSEWHERE })
      const instruction = body.instruction.trim()
      if (!instruction || body.from > body.to || body.to >= file.blocks.length) return status(400, { detail: 'Pick a part of the text and say what should change' })
      return streamLines(request, async function* (signal) {
        yield* suggestChange(file, { from: body.from, to: body.to, instruction }, signal)
        const suggested = await readFile(file.uid)
        if (!suggested) throw new Error('The file is gone.')
        yield { type: 'file', file: fileJson(suggested) }
      }, (error) => describeError(error).detail)
    },
    {
      body: t.Object({ version: t.Integer(), from: t.Integer({ minimum: 0 }), to: t.Integer({ minimum: 0 }), instruction: t.String({ minLength: 1, maxLength: 1000 }) }),
      detail: { description: 'Lets the AI rewrite the blocks `from` to `to`. Every new sentence must name a source, and its numbers must be in it. The text stays as it is until the suggestion is accepted. Streams `calls` and `results`, then `file` with a `suggestion`, or `error`.' },
    },
  )
  .post('/:uid/suggestion/:suggestion/accept', async ({ params }) =>
    (await acceptSuggestion(params.uid, params.suggestion)) ? showFile(params.uid) : status(409, { detail: SUGGESTION_GONE }))
  .delete('/:uid/suggestion/:suggestion', async ({ params }) =>
    (await refuseSuggestion(params.uid, params.suggestion)) ? showFile(params.uid) : status(409, { detail: SUGGESTION_GONE }))
  .delete('/:uid', async ({ params }) => {
    if (!(await deleteFile(params.uid))) return status(404, { detail: 'File not found' })
    return { deleted: true, file_uid: params.uid }
  })

const providerParams = t.Object({ provider: t.Union([t.Literal('general'), t.Literal('chat')]) })

const settingsRoutes = new Elysia({ prefix: '/api/settings', tags: ['Settings'] })
  .get('', () => describeSettings(), { detail: { description: 'The providers in use. An API key is never returned, only its last four characters.' } })
  .put(
    '/:provider',
    async ({ params, body }) => {
      const problem = await saveSettings(params.provider, body)
      return problem ? status(400, { detail: problem }) : describeSettings()
    },
    {
      params: providerParams,
      body: t.Object({ url: t.String({ maxLength: 500 }), model: t.String({ maxLength: 200 }), key: t.Optional(t.String({ maxLength: 500 })) }),
      detail: { description: 'Used from the next call on. `key` can be left out while the address stays the same.' },
    },
  )
  .delete('/:provider', async ({ params }) => {
    await clearSettings(params.provider)
    return describeSettings()
  }, { params: providerParams, detail: { description: 'Forgets what was set in the app, so `.env` counts again.' } })
  .post('/:provider/check', async ({ params }) => {
    await checkSettings(params.provider)
    return { works: true }
  }, { params: providerParams, detail: { description: 'Makes one small call of each kind the provider is used for.' } })

export const app = new Elysia()
  .use(openapi({ documentation: { info: { title: 'AI Researcher API', version: '0.1.0' } } }))
  .onError(({ code, error, set }) => {
    if (code === 'VALIDATION') {
      set.status = 422
      return { detail: error.all.map((e) => e.summary ?? 'Invalid value').join('; ') || 'Invalid request' }
    }
    if (code === 'NOT_FOUND') return { detail: 'Not found' }
    if (code === 'PARSE') return { detail: 'The request body could not be read' }
    if (!(error instanceof ProposalRefused)) console.error(error)
    const { status, detail } = describeError(error)
    set.status = status
    return { detail }
  })
  .use(libraryRoutes)
  .use(paperRoutes)
  .use(memoryRoutes)
  .use(chatRoutes)
  .use(planRoutes)
  .use(experimentRoutes)
  .use(proposalRoutes)
  .use(historyRoutes)
  .use(fileRoutes)
  .use(settingsRoutes)
