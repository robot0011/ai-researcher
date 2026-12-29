import { and, eq, inArray, notInArray, sql } from 'drizzle-orm'
import { db } from './db'
import { embed } from './embeddings'
import { mentions } from './ontology'
import { type Part, partsOf } from './paper-parts'
import { chunkUid } from './papers'
import { rerank } from './rerank'
import { chunks, libraries, papers } from './schema'
import { searchVectors } from './vectors'

export interface SearchScope {
  libraryUid?: string | null
  paperUid?: string | null
}

interface Filter extends SearchScope {
  chunkUids?: string[]
}

const CANDIDATES = 50

/** Vectors find many passages that may fit, and the reranker picks the few that do. */
export async function findPassages(query: string, scope: SearchScope, limit = 5) {
  const [vector] = (await embed([query])) as [number[]]
  return { vector, matches: await rerank(query, await searchChunks(vector, scope, CANDIDATES), limit) }
}

export async function searchChunks(queryVector: number[], filter: Filter, limit = 5) {
  if (filter.chunkUids?.length === 0) return []
  const found = await searchVectors(queryVector, filter, limit)
  if (found.length === 0) return []
  const rows = await db
    .select({
      position: chunks.position,
      paperUid: papers.uid,
      title: papers.title,
      page: chunks.page,
      section: chunks.section,
      text: chunks.text,
    })
    .from(chunks)
    .innerJoin(papers, eq(chunks.paperId, papers.id))
    .where(
      and(
        inArray(papers.uid, [...new Set(found.map((f) => f.paperUid))]),
        inArray(sql`${papers.uid} || '_c' || ${chunks.position}`, found.map((f) => f.uid)),
      ),
    )
  const passages = new Map(rows.map(({ position, ...row }) => [chunkUid(row.paperUid, position), row]))
  // A passage deleted a moment ago can still be found, but there is nothing left to show.
  return found.flatMap(({ uid, score }) => {
    const passage = passages.get(uid)
    return passage ? [{ uid, ...passage, score }] : []
  })
}

/** The passages of a paper that name the second thing, or only those that name both if there are any. Names are the keys of the graph. */
export async function findNaming(paperUid: string, first: string[], second: string[]): Promise<string[]> {
  const rows = await db.select({ position: chunks.position, text: chunks.text }).from(chunks).innerJoin(papers, eq(chunks.paperId, papers.id)).where(eq(papers.uid, paperUid))
  const naming = (names: string[], passages: typeof rows) => passages.filter(({ text }) => names.some((name) => mentions(text, name)))
  const named = naming(second, rows)
  const both = naming(first, named)
  return (both.length > 0 ? both : named).map(({ position }) => chunkUid(paperUid, position))
}

/** The passages of all indexed papers but the named ones. */
export async function listChunkUids({ libraryUid }: SearchScope, exceptPaperUids: string[]): Promise<string[]> {
  const rows = await db.select({ paperUid: papers.uid, position: chunks.position }).from(chunks).innerJoin(papers, eq(chunks.paperId, papers.id)).innerJoin(libraries, eq(papers.libraryId, libraries.id))
    .where(and(eq(papers.status, 'indexed'), libraryUid ? eq(libraries.uid, libraryUid) : undefined, notInArray(papers.uid, exceptPaperUids)))
  return rows.map((r) => chunkUid(r.paperUid, r.position))
}

/** The passages of one part of a paper, in reading order. */
export async function findPart(paperUid: string, part: Part): Promise<string[]> {
  const rows = await db.select({ position: chunks.position, section: chunks.section }).from(chunks).innerJoin(papers, eq(chunks.paperId, papers.id)).where(eq(papers.uid, paperUid)).orderBy(chunks.position)
  const parts = partsOf(rows.map((r) => r.section))
  return rows.filter((_, i) => parts[i] === part).map((r) => chunkUid(paperUid, r.position))
}

const REVIEW_PARTS: [Part, number][] = [['abstract', 4], ['results', 4], ['method', 2], ['limitations', 2]]

/** What a review reads of one paper: its abstract, what fits the topic best, and the closest passages of the parts that hold results and conditions. */
export async function openForReview(paperUid: string, topic: string) {
  const { vector, matches } = await findPassages(topic, { paperUid })
  const parts = await Promise.all(REVIEW_PARTS.map(async ([part, limit]) => searchChunks(vector, { paperUid, chunkUids: await findPart(paperUid, part) }, limit)))
  const found = new Map([...matches, ...parts.flat()].map((p) => [p.uid, p]))
  return [...found.values()].map(({ uid, ...p }) => ({ id: uid, ...p }))
}

export async function listPapers(scope: SearchScope) {
  return db
    .select({ uid: papers.uid, title: papers.title, status: papers.status, readAt: papers.readAt })
    .from(papers)
    .innerJoin(libraries, eq(papers.libraryId, libraries.id))
    .where(
      and(
        scope.libraryUid ? eq(libraries.uid, scope.libraryUid) : undefined,
        scope.paperUid ? eq(papers.uid, scope.paperUid) : undefined,
      ),
    )
    .orderBy(papers.id)
}

export const listPaperUids = async (scope: SearchScope) => (await listPapers(scope)).map((p) => p.uid)

export type Source = Awaited<ReturnType<typeof searchChunks>>[number] & {
  /** Concepts or datasets that led here through the graph. Missing when the text itself matched. */
  via?: string[]
}
