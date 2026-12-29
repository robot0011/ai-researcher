import { and, asc, eq } from 'drizzle-orm'
import type { Side, Thing } from './compare'
import { db } from './db'
import { embed } from './embeddings'
import { entityKey, mentions } from './ontology'
import { chunkUid } from './papers'
import { rerank } from './rerank'
import { chunks, libraries, papers } from './schema'
import { type SearchScope, searchChunks } from './search'
import { joinPage } from './table-rows'

const OPENING_PASSAGES = 2

/** Finds what a library says about things that the user names, by their names first and by meaning second. */
export async function openLibrary(scope: SearchScope) {
  // shortcut: reads the text of the whole library for each comparison, fine for some hundred papers.
  const all = await db.select({ paperUid: papers.uid, title: papers.title, position: chunks.position, page: chunks.page, section: chunks.section, text: chunks.text })
    .from(chunks).innerJoin(papers, eq(chunks.paperId, papers.id)).innerJoin(libraries, eq(papers.libraryId, libraries.id))
    .where(and(eq(papers.status, 'indexed'), scope.libraryUid ? eq(libraries.uid, scope.libraryUid) : undefined, scope.paperUid ? eq(papers.uid, scope.paperUid) : undefined))
    .orderBy(asc(papers.id), asc(chunks.position))
  const passages = all.map(({ position, ...p }) => ({ id: chunkUid(p.paperUid, position), ...p }))

  const naming = (thing: Thing) => passages.filter((p) => [thing.name, ...thing.spellings].some((name) => mentions(p.text, entityKey(name))))
  /** Passages that name the thing, and all of the paper that names it most: there it is often called "our method". */
  function about(thing: Thing) {
    const named = naming(thing)
    const counts = Map.groupBy(named, (p) => p.paperUid)
    const [most] = [...counts].sort((a, b) => b[1].length - a[1].length)[0] ?? []
    const home = thing.paperUid ?? most
    return passages.filter((p) => p.paperUid === home || named.includes(p))
  }

  async function search(things: Thing[], side: Side, query: string, limit: number) {
    const ofEach = side === 'together' ? things.map((t) => new Set(naming(t))) : []
    const allowed = side === 'together' ? passages.filter((p) => ofEach.filter((own) => own.has(p)).length > 1) : about(things[side] as Thing)
    if (allowed.length === 0) return []
    const text = `${side === 'together' ? things.map((t) => t.name).join(' and ') : things[side]?.name}: ${query}`
    const [vector] = (await embed([text])) as [number[]]
    const best = await rerank(text, await searchChunks(vector, { chunkUids: allowed.map((p) => p.id) }, 50), limit)
    return best.map(({ uid, score, ...p }) => ({ id: uid, ...p }))
  }

  async function pages(things: Thing[]) {
    const named = things.map((t) => new Set(naming(t)))
    const mentionsIn = Map.groupBy(named.flatMap((own) => [...own]), (p) => p.paperUid)
    return [...Map.groupBy(passages, (p) => `${p.paperUid} ${p.page}`).values()]
      .filter((page) => named.filter((own) => page.some((p) => own.has(p))).length > 1)
      .sort((a, b) => (mentionsIn.get(b[0]!.paperUid)?.length ?? 0) - (mentionsIn.get(a[0]!.paperUid)?.length ?? 0))
      .map(joinPage)
  }

  return {
    search,
    pages,
    locate: async (things: Thing[]) => things.map((t) => t.paperUid != null || naming(t).length > 0),
    opening: (paperUid: string) => passages.filter((p) => p.paperUid === paperUid).slice(0, OPENING_PASSAGES).map((p) => p.text).join(' '),
  }
}
