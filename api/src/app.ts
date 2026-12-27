import { openapi } from '@elysiajs/openapi'
import { Neo4jError } from 'neo4j-driver'
import { asc, count, desc, eq } from 'drizzle-orm'
import { Elysia, status, t } from 'elysia'
import type { AgentEvent, NumberedSource } from './agent'
import { type AutoEvent, answerAutomatically, answerQuestion, answerWithAgent, answerWithPaperTask, numberSources } from './answer'
import { answerKey, findAnswer, mayRemember } from './answer-memory'
import { type ClarifyAnswer, type PlanAnswer, answerWithPlan, papersOfPlan, runSteps } from './answer-plan'
import { ArxivError, downloadArxivPdf, isArxivId, isPdf } from './arxiv'
import { type StoredAnswer, deleteChat, finishPlan, listChats, movePlan, readChat, saveTurn } from './chats'
import { DEFAULT_LIBRARY, db } from './db'
import { EmbeddingError } from './embeddings'
import { RerankError } from './rerank'
import { type CompleteQuestion, chatStep, readInChat } from './follow-up'
import { deletePaperGraph, readPaperGraph, replaceMemoryGraph } from './graph'
import { arxivName, suggestPapers } from './literature'
import { LLMError } from './llm'
import { deleteNote, markRead, readMemory, readMemoryMap, saveNote } from './memory'
import { deletePaperFile, indexPaper, paperFile, savePaper } from './papers'
import { chunks, libraries, papers } from './schema'
import { TASKS } from './paper-tasks'
import { REVIEW_PAPERS } from './review'
import { deleteReview, listReviews, readReview, runReview, saveReview } from './reviews'
import { findProblem } from './plan'
import { listPaperUids, listPapers } from './search'
import { streamLines } from './stream'
import { VectorStoreError, deletePaperVectors } from './vectors'

const MAX_UPLOAD_MB = 50

const findLibrary = async (uid: string) => (await db.select({ id: libraries.id }).from(libraries).where(eq(libraries.uid, uid)))[0]

/** Saves the paper and reads it in the background. */
async function addPaper(libraryId: number, name: string, pdf: Uint8Array) {
  const paper = await savePaper(libraryId, name, pdf)
  indexPaper(paper, pdf).catch((error) => console.error('Could not record the indexing failure:', error))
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
      if (!name) return status(400, { detail: 'Library name cannot be empty' })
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
    if (params.uid === DEFAULT_LIBRARY) return status(400, { detail: 'The default library cannot be deleted' })
    const removed = await listPaperUids({ libraryUid: params.uid })
    // Neo4j and Qdrant go first: if one fails, Postgres still lists the papers and the delete can be repeated.
    if (removed.length > 0) {
      await deletePaperGraph(removed)
      await deletePaperVectors(removed)
    }
    await replaceMemoryGraph(params.uid, null)
    const deleted = await db.delete(libraries).where(eq(libraries.uid, params.uid)).returning({ id: libraries.id })
    if (deleted.length === 0) return status(404, { detail: 'Library not found' })
    await Promise.all(removed.map(deletePaperFile))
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
        total_entities: paper.totalEntities,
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
      if (!library) return status(404, { detail: 'Library not found' })
      return addPaper(library.id, body.file.name, pdf)
    },
    { body: t.Object({ file: t.File({ maxSize: `${MAX_UPLOAD_MB}m` }), library_uid: t.Optional(t.String()) }) },
  )
  .post(
    '/arxiv',
    async ({ body }) => {
      if (!isArxivId(body.arxiv_id)) return status(400, { detail: 'This is not an arXiv id' })
      const library = await findLibrary(body.library_uid)
      if (!library) return status(404, { detail: 'Library not found' })
      return addPaper(library.id, arxivName(body.arxiv_id), await downloadArxivPdf(body.arxiv_id, MAX_UPLOAD_MB * 1024 * 1024))
    },
    {
      body: t.Object({ arxiv_id: t.String({ maxLength: 40 }), library_uid: t.String() }),
      detail: { description: 'Downloads a paper from arXiv and reads it like an uploaded one.' },
    },
  )
  .get('/:uid/file', async ({ params }) => {
    // The path is built from the stored id, never from the request.
    const [paper] = await db.select({ uid: papers.uid }).from(papers).where(eq(papers.uid, params.uid))
    const file = paper && paperFile(paper.uid)
    if (!file || !(await file.exists())) return status(404, { detail: 'The PDF of this paper was not found' })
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
    await deletePaperGraph([params.uid])
    await deletePaperVectors([params.uid])
    const deleted = await db.delete(papers).where(eq(papers.uid, params.uid)).returning({ id: papers.id })
    if (deleted.length === 0) return status(404, { detail: 'Paper not found' })
    await deletePaperFile(params.uid)
    return { deleted: true, paper_uid: params.uid }
  })

const graphRoutes = new Elysia({ prefix: '/api/graph', tags: ['Graph'] }).get(
  '',
  async ({ query }) => readPaperGraph(await listPaperUids({ libraryUid: query.library_uid, paperUid: query.paper_uid })),
  { query: t.Object({ library_uid: t.Optional(t.String()), paper_uid: t.Optional(t.String()) }) },
)

const memoryRoutes = new Elysia({ prefix: '/api/memory', tags: ['Memory'] })
  .get(
    '',
    async ({ query }) => {
      const { notes, read, next } = await readMemory(query.library_uid)
      return {
        notes: notes.map((n) => ({ note_uid: n.uid, text: n.text, question: n.question, paper_uids: n.papers, topics: n.topics, created_at: n.createdAt.toISOString() })),
        read,
        next: next.map((p) => ({ paper_uid: p.uid, title: p.title, via: p.via })),
      }
    },
    {
      query: t.Object({ library_uid: t.String() }),
      detail: { description: 'What the user noted and read in a library, and which papers of the library connect to it but were not opened yet.' },
    },
  )
  .get('/graph', ({ query }) => readMemoryMap(query.library_uid), { query: t.Object({ library_uid: t.String() }) })
  .post(
    '/notes',
    async ({ body }) => {
      const text = body.text.trim()
      if (!text) return status(400, { detail: 'A note cannot be empty' })
      const library = await findLibrary(body.library_uid)
      if (!library) return status(404, { detail: 'Library not found' })
      const uid = await saveNote({ libraryUid: body.library_uid, text, question: body.question?.trim() || null, paperUids: body.paper_uids })
      if (!uid) return status(400, { detail: 'Some of these papers are not in this library' })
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
  .delete('/notes/:uid', async ({ params }) => {
    if (!(await deleteNote(params.uid))) return status(404, { detail: 'Note not found' })
    return { deleted: true, note_uid: params.uid }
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

const withChat = async (body: ChatTurn, answer: StoredAnswer, memoryKey?: string | null) => ({
  ...answer,
  chat_uid: await saveTurn({ libraryUid: body.library_uid, chatUid: body.chat_uid, question: body.message, answer, memoryKey }),
})

type StepEvent = Exclude<AgentEvent, { type: 'answer' }>

function addToSteps(steps: { id: string }[], event: StepEvent) {
  if (event.type === 'calls') return [...steps, ...event.calls]
  const results = new Map(event.results.map((r) => [r.id, r]))
  return steps.map((s) => ({ ...s, ...results.get(s.id) }))
}

const citationJson = (source: NumberedSource & { reason?: string }) => ({
  number: source.number,
  chunk_uid: source.id,
  paper_uid: source.paperUid,
  title: source.title,
  text: source.text,
  page_number: source.page,
  section: source.section,
  score: source.score,
  via: source.via,
  url: source.url,
  reason: source.reason,
})

function describeError(error: unknown): { status: number; detail: string } {
  if (error instanceof LLMError || error instanceof EmbeddingError || error instanceof RerankError || error instanceof ArxivError) return { status: 502, detail: error.message }
  if (error instanceof Neo4jError) return { status: 503, detail: 'The graph database (Neo4j) is not available' }
  if (error instanceof VectorStoreError) return { status: 503, detail: 'The vector database (Qdrant) is not available' }
  return { status: 500, detail: 'Internal server error' }
}

interface RememberedAnswer {
  type: 'remembered'
  answer: StoredAnswer
  cost: number
}

type ChatEvent = AutoEvent | PlanAnswer | ClarifyAnswer | RememberedAnswer

const readMessage = (body: ChatTurn, signal?: AbortSignal) => readInChat(body.message, { chatUid: body.chat_uid, libraryUid: body.library_uid }, signal)

/** Completes a follow-up such as "and the newest version?" from the chat, shows how it was understood, and then answers it. */
async function* answerInChat(body: ChatTurn, signal: AbortSignal, answer: (read: CompleteQuestion) => AsyncGenerator<ChatEvent>): AsyncGenerator<ChatEvent> {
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
const streamRemembered = (body: typeof questionBody.static, request: Request, mode: 'auto' | 'agent', answer: (read: CompleteQuestion, signal: AbortSignal) => AsyncGenerator<ChatEvent>) => {
  let key: string | null = null
  return streamAndSave(
    request,
    (signal) => answerInChat(body, signal, async function* (read) {
      key = await answerKey({ question: read.question, mode, libraryUid: body.library_uid, paperUid: body.paper_uid })
      const known = key && !body.fresh ? await findAnswer(key) : null
      if (known) yield { type: 'remembered', answer: known, cost: 0 }
      else yield* answer(read, signal)
    }),
    // The copy of a remembered answer gets no key, or it would never grow old.
    (shown) => withChat(body, shown, !shown.remembered_at && mayRemember(shown) ? key : null),
  )
}

/** Sends the steps of an answer, and then the answer as it was saved. */
const streamAndSave = (request: Request, answer: (signal: AbortSignal) => AsyncGenerator<ChatEvent>, save: (answer: StoredAnswer) => Promise<object>) =>
  streamLines(request, async function* (signal) {
    let steps: { id: string }[] = []
    for await (const event of answer(signal)) {
      if (event.type === 'needs_papers') {
        yield { type: event.type, task: event.task, paper_uids: event.papers.map((p) => p.uid) }
      } else if (event.type === 'remembered') {
        yield { type: 'answer', ...(await save({ ...event.answer, steps, cost: event.cost, remembered_at: event.answer.created_at, created_at: new Date().toISOString() })) }
      } else if (event.type !== 'answer') {
        steps = addToSteps(steps, event)
        yield event
      } else {
        const { type, sources, graph, ...answer } = event
        const shown = { ...answer, role: 'assistant' as const, citations: sources.map(citationJson), subgraph: graph, steps, created_at: new Date().toISOString() }
        yield { type, ...(await save(shown)) }
      }
    }
  }, (error) => describeError(error).detail)

/** The chosen papers, or why this choice cannot be read. */
async function pickPapers(libraryUid: string, uids: string[], { min, max }: { min: number; max: number }) {
  const indexed = (await listPapers({ libraryUid })).filter((p) => p.status === 'indexed')
  const wanted = [...new Set(uids)]
  const papers = wanted.flatMap((uid) => indexed.find((p) => p.uid === uid) ?? [])
  if (papers.length < wanted.length) return { papers, problem: 'Some of these papers are not ready or not in this library' }
  if (papers.length < min || papers.length > max) return { papers, problem: `Choose ${min} to ${max} papers for this task` }
  return { papers, problem: null }
}

const chatRoutes = new Elysia({ prefix: '/api/chat', tags: ['Chat'] })
  .post(
    '/message',
    async ({ body }) => {
      const read = await readMessage(body)
      const { content, sources, graph, missing } = await answerQuestion(read.question, {
        libraryUid: body.library_uid,
        paperUid: body.paper_uid,
      })
      return withChat(body, {
        role: 'assistant',
        content,
        citations: numberSources(sources).map(citationJson),
        subgraph: graph,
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
      return streamRemembered(body, request, 'auto', (read, signal) => answerAutomatically(read.question, scope, { signal, chatUid: body.chat_uid, mayUseWeb: read.mayUseWeb }))
    },
    {
      body: questionBody,
      detail: {
        description: 'Chooses agent, compare, gaps, literature or chat for the question and streams the events of `/api/chat/agent`. The call `choose_mode` names the choice. If the message was completed from the chat, `read_chat` comes first and holds the full question. When the library does not cover the topic, the answer has `kind: "web"` and explains it from web pages. Sends only `needs_papers` when the user has to pick the papers first.',
      },
    },
  )
  .post(
    '/agent',
    ({ body, request }) => {
      const scope = { libraryUid: body.library_uid, paperUid: body.paper_uid }
      return streamRemembered(body, request, 'agent', (read, signal) => answerWithAgent(read.question, scope, { signal }))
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
      const { papers, problem } = await pickPapers(body.library_uid, body.paper_uids, TASKS[body.task].papers)
      if (problem) return status(400, { detail: problem })
      return streamEvents(body, request, (signal) => answerWithPaperTask(body.task, body.message, papers, { signal }))
    },
    {
      body: t.Object({
        task: t.Union([t.Literal('compare'), t.Literal('gaps')]),
        message: t.String({ minLength: 1, maxLength: 4000 }),
        library_uid: t.String(),
        paper_uids: t.Array(t.String(), { maxItems: 100 }),
        chat_uid: t.Optional(t.Nullable(t.String())),
      }),
      detail: { description: 'Compares papers or looks for research gaps. Streams the same events as `/api/chat/agent`.' },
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

const reviewJson = ({ uid, topic, content, createdAt, libraryUid }: NonNullable<Awaited<ReturnType<typeof readReview>>>) => {
  const { sources, papers, silent, failed, claims, ...rest } = content
  const paperJson = (p: { uid: string; title: string }) => ({ paper_uid: p.uid, title: p.title })
  return {
    ...rest,
    review_uid: uid,
    library_uid: libraryUid,
    topic,
    claims: claims.map(({ paper, ...c }) => ({ ...c, paper_uid: paper })),
    citations: sources.map(citationJson),
    papers: papers.map(paperJson),
    silent: silent.map(paperJson),
    failed: failed.map(paperJson),
    created_at: createdAt.toISOString(),
  }
}

const reviewRoutes = new Elysia({ prefix: '/api/reviews', tags: ['Reviews'] })
  .get(
    '',
    async ({ query }) => (await listReviews(query.library_uid)).map((r) => ({ review_uid: r.uid, topic: r.topic, created_at: r.createdAt.toISOString() })),
    { query: t.Object({ library_uid: t.String() }) },
  )
  .post(
    '',
    async ({ body, request }) => {
      const topic = body.topic.trim()
      if (!topic) return status(400, { detail: 'Name the topic of the review' })
      const { papers, problem } = await pickPapers(body.library_uid, body.paper_uids, REVIEW_PAPERS)
      if (problem) return status(400, { detail: problem })
      return streamLines(request, async function* (signal) {
        for await (const event of runReview(topic, papers, { signal })) {
          yield event.type === 'review' ? { type: event.type, review: reviewJson(await saveReview(body.library_uid, topic, event.review)) } : event
        }
      }, (error) => describeError(error).detail)
    },
    {
      body: t.Object({ library_uid: t.String(), topic: t.String({ minLength: 1, maxLength: 300 }), paper_uids: t.Array(t.String(), { maxItems: 100 }) }),
      detail: { description: 'Writes a literature review of the chosen papers on one topic and saves it. Streams `calls` and `results` for each step, then `review` or `error`.' },
    },
  )
  .get('/:uid', async ({ params }) => {
    const review = await readReview(params.uid)
    return review ? reviewJson(review) : status(404, { detail: 'Review not found' })
  })
  .delete('/:uid', async ({ params }) => {
    if (!(await deleteReview(params.uid))) return status(404, { detail: 'Review not found' })
    return { deleted: true, review_uid: params.uid }
  })

export const app = new Elysia()
  .use(openapi({ documentation: { info: { title: 'AI Researcher API', version: '0.1.0' } } }))
  .onError(({ code, error, set }) => {
    if (code === 'VALIDATION') {
      set.status = 422
      return { detail: error.all.map((e) => e.summary ?? 'Invalid value').join('; ') || 'Invalid request' }
    }
    if (code === 'NOT_FOUND') return { detail: 'Not found' }
    if (code === 'PARSE') return { detail: 'The request body could not be read' }
    console.error(error)
    const { status, detail } = describeError(error)
    set.status = status
    return { detail }
  })
  .use(libraryRoutes)
  .use(paperRoutes)
  .use(graphRoutes)
  .use(memoryRoutes)
  .use(chatRoutes)
  .use(planRoutes)
  .use(historyRoutes)
  .use(reviewRoutes)
