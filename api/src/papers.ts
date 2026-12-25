import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { startActiveObservation } from '@langfuse/tracing'
import { and, eq, inArray, ne } from 'drizzle-orm'
import { db } from './db'
import { embed } from './embeddings'
import { env } from './env'
import { extractKnowledge, retryOnce } from './extract'
import { deletePaperGraph, readKnownEntities, readVocabulary, savePaperGraph } from './graph'
import { generateText } from './llm'
import { mirrorMemory } from './memory'
import { type Knowledge, matchToKnown, placeInLibrary } from './ontology'
import { chunkBlocks, readPaper } from './pdf'
import { chunks, libraries, papers } from './schema'
import { deletePaperVectors, findMissing, replacePaperVectors, saveVectors } from './vectors'

const RESTORE_BATCH = 500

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

// The same id names a passage in Postgres, Qdrant and Neo4j.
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
    await deletePaperVectors([paper.uid])
    return { level: 'ERROR' as const, statusMessage: errorMessage }
  }
}

/** Reads a stored paper again. Everything that calls a model comes first, so its failure leaves the old passages in place. */
export async function reindexPaper(paper: NewPaper, pdf: Uint8Array) {
  return store(paper, await prepare(paper, pdf, { graph: true }))
}

async function prepare(paper: NewPaper, pdf: Uint8Array, options: { graph: boolean }) {
  const { title, abstract, totalPages, blocks } = await readPaper(pdf)
  const parts = chunkBlocks(blocks)
  if (parts.length === 0) throw new Error('No text was found in this PDF. It may be a scan.')
  const [vectors, graph] = await Promise.all([
    embed(parts.map((c) => embeddingText(title, c))),
    options.graph ? extractKnowledge(title, parts.map((c) => ({ uid: chunkUid(paper.uid, c.index), page: c.page, section: c.section, text: c.text }))) : null,
  ])
  return { title: title || paper.title, abstract, totalPages, parts, vectors, graph }
}

let lastInLine: Promise<unknown> = Promise.resolve()

/** Each paper has to see the names of the one before it, or two papers would add the same entity twice. */
function oneAtATime<T>(run: () => Promise<T>): Promise<T> {
  const result = lastInLine.then(run)
  lastInLine = result.catch(() => {})
  return result
}

/** Connects a paper to the rest of the graph in place of what was stored for it before. Returns how many entities and findings it has. */
async function addToGraph(paper: NewPaper, title: string, extracted: Knowledge): Promise<number> {
  const library = db.select({ id: papers.libraryId }).from(papers).where(eq(papers.id, paper.id))
  const others = await db.select({ uid: papers.uid }).from(papers).where(and(inArray(papers.libraryId, library), ne(papers.id, paper.id)))
  const vocabulary = await readVocabulary(others.map((p) => p.uid))
  const placed = await retryOnce(() => placeInLibrary(title, extracted, vocabulary, (system, user) =>
    generateText('place-in-library', system, user, { json: true })))
  await deletePaperGraph([paper.uid])
  const { graph, merges } = matchToKnown(placed.graph, await readKnownEntities())
  await savePaperGraph({ uid: paper.uid, title }, graph, merges)
  // The links of notes went with the old paper, and joined entities can belong to any library.
  await mirrorMemory()
  return graph.entities.length + graph.findings.length
}

async function store(paper: NewPaper, { title, abstract, totalPages, parts, vectors, graph }: Awaited<ReturnType<typeof prepare>>) {
  const totalEntities = graph ? await oneAtATime(() => addToGraph(paper, title, graph)) : 0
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
    const [library] = await tx.select({ uid: libraries.uid }).from(libraries).innerJoin(papers, eq(papers.libraryId, libraries.id)).where(eq(papers.id, paper.id))
    if (!library) throw new Error('The paper was deleted while it was being indexed.')
    // Last, so that a failure in Qdrant undoes the changes above.
    await replacePaperVectors(paper.uid, parts.map((c, i) => ({
      uid: chunkUid(paper.uid, c.index), paperUid: paper.uid, libraryUid: library.uid, vector: vectors[i] as number[],
    })))
  })
  return { pages: totalPages, passages: parts.length, entities: totalEntities }
}

/** Copies vectors that Qdrant does not have from Postgres, such as after its data was lost. Returns how many. */
export async function restoreVectors(): Promise<number> {
  const stored = await db
    .select({ id: chunks.id, position: chunks.position, paperUid: papers.uid, libraryUid: libraries.uid })
    .from(chunks)
    .innerJoin(papers, eq(chunks.paperId, papers.id))
    .innerJoin(libraries, eq(papers.libraryId, libraries.id))
  const byUid = new Map(stored.map((c) => [chunkUid(c.paperUid, c.position), c]))
  const missing = await findMissing([...byUid.keys()])
  for (let i = 0; i < missing.length; i += RESTORE_BATCH) {
    const batch = missing.slice(i, i + RESTORE_BATCH).flatMap((uid) => ({ uid, ...byUid.get(uid)! }))
    const rows = await db.select({ id: chunks.id, vector: chunks.embedding }).from(chunks).where(inArray(chunks.id, batch.map((c) => c.id)))
    const vectorOf = new Map(rows.map((r) => [r.id, r.vector]))
    await saveVectors(batch.flatMap(({ id, uid, paperUid, libraryUid }) => {
      const vector = vectorOf.get(id)
      return vector ? [{ uid, paperUid, libraryUid, vector }] : []
    }))
  }
  return missing.length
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
