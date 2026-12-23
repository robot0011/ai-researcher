import { openapi } from '@elysiajs/openapi'
import { Neo4jError } from 'neo4j-driver'
import { asc, count, desc, eq } from 'drizzle-orm'
import { Elysia, status, t } from 'elysia'
import type { NumberedSource } from './agent'
import { answerQuestion, answerWithAgent } from './answer'
import { DEFAULT_LIBRARY, db } from './db'
import { EmbeddingError } from './embeddings'
import { deletePaperGraph, readPaperGraph } from './graph'
import { LLMError } from './llm'
import { deletePaperFile, indexPaper, savePaper } from './papers'
import { chunks, libraries, papers } from './schema'
import { listPaperUids } from './search'

const MAX_UPLOAD = '50m'

const isPdf = (bytes: Uint8Array) => new TextDecoder('latin1').decode(bytes.subarray(0, 1024)).includes('%PDF-')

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
    // Neo4j goes first: if it fails, Postgres still lists the papers and the delete can be repeated.
    if (removed.length > 0) await deletePaperGraph(removed)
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
      const [library] = await db
        .select({ id: libraries.id })
        .from(libraries)
        .where(eq(libraries.uid, body.library_uid ?? DEFAULT_LIBRARY))
      if (!library) return status(404, { detail: 'Library not found' })
      const paper = await savePaper(library.id, body.file.name, pdf)
      indexPaper(paper, pdf).catch((error) => console.error('Could not record the indexing failure:', error))
      return { paper_uid: paper.uid, status: paper.status }
    },
    { body: t.Object({ file: t.File({ maxSize: MAX_UPLOAD }), library_uid: t.Optional(t.String()) }) },
  )
  .delete('/:uid', async ({ params }) => {
    await deletePaperGraph([params.uid])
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

const chatBody = t.Object({
  message: t.String({ minLength: 1, maxLength: 4000 }),
  library_uid: t.Optional(t.Nullable(t.String())),
  paper_uid: t.Optional(t.Nullable(t.String())),
})

const citationJson = (source: Omit<NumberedSource, 'title'>) => ({
  number: source.number,
  chunk_uid: source.id,
  paper_uid: source.paperUid,
  text: source.text,
  page_number: source.page,
  score: source.score,
  via: source.via,
  url: source.url,
})

function describeError(error: unknown): { status: number; detail: string } {
  if (error instanceof LLMError || error instanceof EmbeddingError) return { status: 502, detail: error.message }
  if (error instanceof Neo4jError) return { status: 503, detail: 'The graph database (Neo4j) is not available' }
  return { status: 500, detail: 'Internal server error' }
}

const chatRoutes = new Elysia({ prefix: '/api/chat', tags: ['Chat'] })
  .post(
    '/message',
    async ({ body }) => {
      const { content, sources, graph } = await answerQuestion(body.message, {
        libraryUid: body.library_uid,
        paperUid: body.paper_uid,
      })
      return {
        role: 'assistant',
        content,
        citations: sources.map(({ uid, ...s }, i) => citationJson({ ...s, id: uid, number: i + 1 })),
        subgraph: graph,
        created_at: new Date().toISOString(),
      }
    },
    { body: chatBody },
  )
  .post(
    '/agent',
    ({ body, request }) => {
      const stop = new AbortController()
      const signal = AbortSignal.any([request.signal, stop.signal])
      const events = answerWithAgent(body.message, { libraryUid: body.library_uid, paperUid: body.paper_uid }, { signal })
      const encoder = new TextEncoder()
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          const send = (event: object) => controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`))
          try {
            for await (const event of events) {
              if (event.type !== 'answer') send(event)
              else {
                const { sources, graph, ...answer } = event
                send({ ...answer, citations: sources.map(citationJson), subgraph: graph, created_at: new Date().toISOString() })
              }
            }
          } catch (error) {
            // The reader is gone, so there is nobody to tell.
            if (signal.aborted) return
            console.error(error)
            // The status line is already sent, so the failure travels as an event.
            send({ type: 'error', detail: describeError(error).detail })
          }
          controller.close()
        },
        // Closing the page stops the agent, and with it the spending.
        cancel: () => stop.abort(),
      })
      return new Response(stream, { headers: { 'content-type': 'application/x-ndjson' } })
    },
    {
      body: chatBody,
      detail: {
        description: 'Streams one JSON object per line: `calls` and `results` for each round of tools, then `answer` or `error`.',
      },
    },
  )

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
  .use(chatRoutes)
