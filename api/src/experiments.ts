import { startActiveObservation } from '@langfuse/tracing'
import { and, eq, inArray } from 'drizzle-orm'
import { db } from './db'
import { embed } from './embeddings'
import { readExperiments } from './experiment-reader'
import { generate } from './llm'
import type { Part } from './paper-parts'
import { inParallel } from './paper-tasks'
import { chunkUid } from './papers'
import { chunks, experiments, libraries, papers } from './schema'
import { findPart, findPassages, searchChunks } from './search'

// What each paper really tested: method, dataset, baselines and scores, with the page. It is read after indexing, so a paper can be used before it is there.

const QUERY = 'datasets, baselines and evaluation metrics of the experiments'
/** At Coding Portal one paper can take a minute. */
const PAPERS_AT_ONCE = 3
const READ_PARTS: [Part, number][] = [['results', 9], ['abstract', 2]]

async function passagesOf(paperUid: string) {
  const [vector] = (await embed([QUERY])) as [number[]]
  const parts = await Promise.all(READ_PARTS.map(async ([part, limit]) => searchChunks(vector, { paperUid, chunkUids: await findPart(paperUid, part) }, limit)))
  const found = parts[0]?.length ? parts.flat() : (await findPassages(QUERY, { paperUid }, 10)).matches
  return found.map(({ uid, ...p }) => ({ id: uid, ...p }))
}

async function readPaper(paper: { id: number; uid: string; title: string }) {
  await startActiveObservation('read-experiments-of-paper', async (chain) => {
    chain.update({ input: paper.title })
    try {
      const passages = await passagesOf(paper.uid)
      const found = await readExperiments(passages, (name, system, user, { think }) => generate(name, system, user, { json: true, think, maxTokens: 4_000 }))
      await db.transaction(async (tx) => {
        // The paper can be deleted or read again while the model reads it.
        const [current] = await tx.update(papers).set({ experimentsStatus: 'read', experimentsError: null }).where(and(eq(papers.id, paper.id), eq(papers.experimentsStatus, 'waiting'))).returning({ id: papers.id })
        if (!current) return
        await tx.delete(experiments).where(eq(experiments.paperId, paper.id))
        if (found.length > 0) {
          await tx.insert(experiments).values(found.map(({ source, ...row }) => ({ ...row, paperId: paper.id, position: Number(source.id.split('_c').at(-1)), page: source.page ?? 0 })))
        }
      })
      chain.update({ output: { experiments: found.length } })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error(`Reading the experiments of paper ${paper.id} failed:`, message)
      chain.update({ level: 'ERROR', statusMessage: message })
      await db.update(papers).set({ experimentsStatus: 'failed', experimentsError: message }).where(eq(papers.id, paper.id))
    }
  }, { asType: 'chain' })
}

let queue: Promise<void> = Promise.resolve()

/** Reads every paper that waits. A failed one waits for the user, or each restart would pay for it again. */
export function readWaitingExperiments(): Promise<void> {
  queue = queue.then(async () => {
    const tried: number[] = []
    while (true) {
      const waiting = await db.select({ id: papers.id, uid: papers.uid, title: papers.title }).from(papers)
        .where(and(eq(papers.status, 'indexed'), eq(papers.experimentsStatus, 'waiting'))).orderBy(papers.id)
      const next = waiting.filter((p) => !tried.includes(p.id))
      if (next.length === 0) return
      tried.push(...next.map((p) => p.id))
      for await (const outcome of inParallel(next, PAPERS_AT_ONCE, readPaper)) if ('error' in outcome) throw outcome.error
    }
  }).catch((error) => console.error('Could not read the experiments:', error))
  return queue
}

/** Null if there is no such library. */
export async function retryExperiments(libraryUid: string): Promise<boolean> {
  const [library] = await db.select({ id: libraries.id }).from(libraries).where(eq(libraries.uid, libraryUid))
  if (!library) return false
  await db.update(papers).set({ experimentsStatus: 'waiting', experimentsError: null }).where(and(eq(papers.libraryId, library.id), eq(papers.experimentsStatus, 'failed')))
  void readWaitingExperiments()
  return true
}

export async function listExperiments(libraryUid: string) {
  const rows = await db
    .select({
      paperUid: papers.uid, title: papers.title, position: experiments.position, page: experiments.page, method: experiments.method, dataset: experiments.dataset,
      baselines: experiments.baselines, metrics: experiments.metrics, quote: experiments.quote,
    })
    .from(experiments)
    .innerJoin(papers, eq(experiments.paperId, papers.id))
    .innerJoin(libraries, eq(papers.libraryId, libraries.id))
    .where(eq(libraries.uid, libraryUid))
    .orderBy(experiments.dataset, papers.id, experiments.id)
  return rows.map(({ position, ...row }) => ({ ...row, chunkUid: chunkUid(row.paperUid, position) }))
}

export type ListedExperiment = Awaited<ReturnType<typeof listExperiments>>[number]

export const listUnread = (libraryUid: string) =>
  db.select({ uid: papers.uid, title: papers.title, status: papers.experimentsStatus, error: papers.experimentsError }).from(papers)
    .innerJoin(libraries, eq(papers.libraryId, libraries.id))
    .where(and(eq(libraries.uid, libraryUid), eq(papers.status, 'indexed'), inArray(papers.experimentsStatus, ['waiting', 'failed'])))
    .orderBy(papers.id)

/** The passages behind the rows, as sources of an answer. */
export async function sourcesOf(rows: ListedExperiment[]) {
  const wanted = [...new Set(rows.map((r) => r.paperUid))]
  if (wanted.length === 0) return new Map<string, string>()
  const texts = await db.select({ paperUid: papers.uid, position: chunks.position, text: chunks.text }).from(chunks).innerJoin(papers, eq(chunks.paperId, papers.id)).where(inArray(papers.uid, wanted))
  return new Map(texts.map((t) => [chunkUid(t.paperUid, t.position), t.text]))
}
