import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { startActiveObservation } from '@langfuse/tracing'
import { eq } from 'drizzle-orm'
import { db } from './db'
import { embed } from './embeddings'
import { env } from './env'
import { extractGraph } from './extract'
import { deletePaperGraph, savePaperGraph } from './graph'
import { chunkPages, readPaper } from './pdf'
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

async function readAndStore(paper: NewPaper, pdf: Uint8Array, options: { graph: boolean }) {
  try {
    const { title, abstract, pages } = await readPaper(pdf)
    const parts = chunkPages(pages)
    if (parts.length === 0) throw new Error('No text was found in this PDF. It may be a scan.')
    const [vectors, graph] = await Promise.all([
      embed(parts.map((c) => c.text)),
      options.graph ? extractGraph(parts.map((c) => ({ uid: chunkUid(paper.uid, c.index), page: c.page, text: c.text }))) : null,
    ])
    if (graph) await savePaperGraph({ uid: paper.uid, title: title || paper.title }, graph)
    const totalEntities = graph ? graph.concepts.length + graph.findings.length : 0

    await db.transaction(async (tx) => {
      await tx.insert(chunks).values(
        parts.map((c, i) => ({
          paperId: paper.id,
          position: c.index,
          page: c.page,
          text: c.text,
          embedding: vectors[i] as number[],
        })),
      )
      await tx
        .update(papers)
        .set({ title: title || paper.title, abstract, totalPages: pages.length, totalEntities, status: 'indexed' })
        .where(eq(papers.id, paper.id))
    })
    return { output: { pages: pages.length, passages: parts.length, entities: totalEntities } }
  } catch (error) {
    console.error(`Indexing paper ${paper.id} failed:`, error)
    const errorMessage = error instanceof Error ? error.message : String(error)
    await db.update(papers).set({ status: 'failed', errorMessage }).where(eq(papers.id, paper.id))
    // Also covers a paper that was deleted while it was being indexed.
    if (options.graph) await deletePaperGraph([paper.uid])
    return { level: 'ERROR' as const, statusMessage: errorMessage }
  }
}

// Indexing runs in this process, so a restart ends it.
export async function failInterruptedPapers() {
  await db
    .update(papers)
    .set({ status: 'failed', errorMessage: 'The server restarted while this paper was being indexed. Upload it again.' })
    .where(eq(papers.status, 'processing'))
}

export const deletePaperFile = (uid: string) => rm(filePath(uid), { force: true })
