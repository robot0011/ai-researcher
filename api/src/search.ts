import { and, cosineDistance, eq, inArray, sql } from 'drizzle-orm'
import { db } from './db'
import { embed } from './embeddings'
import { chunkUid } from './papers'
import { rerank } from './rerank'
import { chunks, libraries, papers } from './schema'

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
  const distance = cosineDistance(chunks.embedding, queryVector)
  const rows = await db
    .select({
      position: chunks.position,
      paperUid: papers.uid,
      title: papers.title,
      page: chunks.page,
      section: chunks.section,
      text: chunks.text,
      score: sql<number>`1 - (${distance})`.mapWith(Number),
    })
    .from(chunks)
    .innerJoin(papers, eq(chunks.paperId, papers.id))
    .innerJoin(libraries, eq(papers.libraryId, libraries.id))
    .where(
      and(
        filter.libraryUid ? eq(libraries.uid, filter.libraryUid) : undefined,
        filter.paperUid ? eq(papers.uid, filter.paperUid) : undefined,
        filter.chunkUids ? inArray(sql`${papers.uid} || '_c' || ${chunks.position}`, filter.chunkUids) : undefined,
      ),
    )
    .orderBy(distance)
    .limit(limit)
  return rows.map(({ position, ...row }) => ({ uid: chunkUid(row.paperUid, position), ...row }))
}

export async function listPapers(scope: SearchScope) {
  return db
    .select({ uid: papers.uid, title: papers.title, status: papers.status })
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
