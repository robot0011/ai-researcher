import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { startActiveObservation } from '@langfuse/tracing'
import { eq } from 'drizzle-orm'
import { db } from './db'
import { embed } from './embeddings'
import { env } from './env'
import { extractGraph } from './extract'
import { deletePaperGraph, savePaperGraph } from './graph'
import { chunkBlocks, readPaper } from './pdf'
import { chunks, papers } from './schema'

const filePath = (uid: string) => join(env.uploadDir, `${uid}.pdf`)

export async function savePaper(libraryId: number, fileName: string, pdf: Uint8Array) {
  const uid = `paper_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`
  await mkdir(env.uploadDir, { recursive: true })
  await Bun.write(filePath(uid), pdf)
  const [paper] = await db
    .insert(papers)
    .values({ uid, libraryId, title: fileName.replace(/\.pdf$/i, '') })
    .returning()
  if (!paper) throw new Error('The paper was not saved.')
  return paper
}

// The same id names a passage in Postgres and in Neo4j.
export const chunkUid = (paperUid: string, position: number) => `${paperUid}_c${position}`

interface NewPaper {
  id: number
  uid: string
  title: string
}

export const indexPaper = (paper: NewPaper, pdf: Uint8Array, options = { graph: true }) =>
  startActiveObservation('index-paper', async (chain) => {
    chain.update({ input: paper.title, metadata: { paper: paper.uid, ...options } })
    chain.update(await readAndStore(paper, pdf, options))
  }, { asType: 'chain' })

// A passage often says only "our model". The title and section say which paper and which part of it this is.
const embeddingText = (title: string, part: { section: string | null; text: string }) =>
  [title, part.section, part.text].filter(Boolean).join('\n')

async function readAndStore(paper: NewPaper, pdf: Uint8Array, options: { graph: boolean }) {
  try {
    return { output: await store(paper, await prepare(paper, pdf, options)) }
  } catch (error) {
    console.error(`Indexing paper ${paper.id} failed:`, error)
    const errorMessage = error instanceof Error ? error.message : String(error)
    await db.update(papers).set({ status: 'failed', errorMessage }).where(eq(papers.id, paper.id))
    // Also covers a paper that was deleted while it was being indexed.
    if (options.graph) await deletePaperGraph([paper.uid])
    return { level: 'ERROR' as const, statusMessage: errorMessage }
  }
}

/** Reads a stored paper again. Everything that calls a model comes first, so its failure leaves the old passages in place. */
export async function reindexPaper(paper: NewPaper, pdf: Uint8Array) {
  const prepared = await prepare(paper, pdf, { graph: true })
  await deletePaperGraph([paper.uid])
  return store(paper, prepared)
}

async function prepare(paper: NewPaper, pdf: Uint8Array, options: { graph: boolean }) {
  const { title, abstract, totalPages, blocks } = await readPaper(pdf)
  const parts = chunkBlocks(blocks)
  if (parts.length === 0) throw new Error('No text was found in this PDF. It may be a scan.')
  const [vectors, graph] = await Promise.all([
    embed(parts.map((c) => embeddingText(title, c))),
    options.graph ? extractGraph(parts.map((c) => ({ uid: chunkUid(paper.uid, c.index), page: c.page, text: c.text }))) : null,
  ])
  return { title: title || paper.title, abstract, totalPages, parts, vectors, graph }
}

async function store(paper: NewPaper, { title, abstract, totalPages, parts, vectors, graph }: Awaited<ReturnType<typeof prepare>>) {
  if (graph) await savePaperGraph({ uid: paper.uid, title }, graph)
  const totalEntities = graph ? graph.concepts.length + graph.findings.length : 0
  await db.transaction(async (tx) => {
    await tx.delete(chunks).where(eq(chunks.paperId, paper.id))
    await tx.insert(chunks).values(
      parts.map((c, i) => ({
        paperId: paper.id,
        position: c.index,
        page: c.page,
        section: c.section,
        text: c.text,
        embedding: vectors[i] as number[],
      })),
    )
    await tx.update(papers).set({ title, abstract, totalPages, totalEntities, status: 'indexed' }).where(eq(papers.id, paper.id))
  })
  return { pages: totalPages, passages: parts.length, entities: totalEntities }
}

// Indexing runs in this process, so a restart ends it.
export async function failInterruptedPapers() {
  await db
    .update(papers)
    .set({ status: 'failed', errorMessage: 'The server restarted while this paper was being indexed. Upload it again.' })
    .where(eq(papers.status, 'processing'))
}

export const paperFile = (uid: string) => Bun.file(filePath(uid))
export const deletePaperFile = (uid: string) => rm(filePath(uid), { force: true })
