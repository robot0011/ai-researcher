import { and, asc, desc, eq, inArray, isNotNull } from 'drizzle-orm'
import { db } from './db'
import { findNextPapers, readMemoryGraph, readNoteTopics, readTopics, replaceMemoryGraph } from './graph'
import { entityKey, mentions, toKey } from './ontology'
import { libraries, notePapers, notes, papers } from './schema'
import { listPaperUids, listPapers } from './search'

// The long memory of a library: notes the user wrote and papers they marked as read. Only the user adds to it, never a model.
// Postgres keeps it. Neo4j gets a copy that is linked to papers and names, which makes it the graph memory:
// what I read or noted --> the names in it --> papers that share these names and that I have not opened yet

const MOST_TOPICS = 8
const NEXT_PAPERS = 5

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

interface NewNote {
  libraryUid: string
  text: string
  question: string | null
  paperUids: string[]
}

let lastInLine: Promise<unknown> = Promise.resolve()

/** Changes the memory and its copy together. If Neo4j refuses the copy, the change is undone. One at a time, so an older copy never replaces a newer one. */
function change<T>(run: (tx: Transaction) => Promise<{ result: T; libraries: string[] }>): Promise<T> {
  const done = lastInLine.then(() => db.transaction(async (tx) => {
    const { result, libraries } = await run(tx)
    for (const uid of libraries) await mirrorLibrary(tx, uid)
    return result
  }))
  lastInLine = done.catch(() => {})
  return done
}

/** Copies the memory of every library to Neo4j again, such as after a paper got new entities. */
export const mirrorMemory = () => change(async (tx) => {
  const noted = await tx.selectDistinct({ uid: libraries.uid }).from(notes).innerJoin(libraries, eq(notes.libraryId, libraries.id))
  const read = await tx.selectDistinct({ uid: libraries.uid }).from(papers).innerJoin(libraries, eq(papers.libraryId, libraries.id)).where(isNotNull(papers.readAt))
  return { result: undefined, libraries: [...new Set([...noted, ...read].map((l) => l.uid))] }
})

async function mirrorLibrary(tx: Transaction, libraryUid: string) {
  const inLibrary = await tx.select({ uid: papers.uid, readAt: papers.readAt }).from(papers).innerJoin(libraries, eq(papers.libraryId, libraries.id)).where(eq(libraries.uid, libraryUid))
  const written = await readNotes(tx, libraryUid)
  const topics = written.length > 0 ? await readTopics(inLibrary.map((p) => p.uid)) : []
  await replaceMemoryGraph(libraryUid, {
    read: inLibrary.filter((p) => p.readAt).map((p) => p.uid),
    notes: written.map(({ uid, text, papers }) => ({ uid, text, papers, topics: findTopics(text, topics) })),
  })
}

/** The names of the graph that a text uses. "Dense passage retrieval" hides "retrieval", because the longer name says more. */
export function findTopics(text: string, topics: { key: string; aliases: string[] }[]): string[] {
  const found = topics.flatMap(({ key, aliases }) => {
    const [longest] = aliases.filter((alias) => mentions(text, alias)).sort((a, b) => b.length - a.length)
    return longest ? [{ key, alias: longest }] : []
  })
  return found
    .filter(({ alias }) => !found.some((other) => other.alias !== alias && other.alias.includes(alias)))
    .sort((a, b) => b.alias.length - a.alias.length)
    .slice(0, MOST_TOPICS)
    .map(({ key }) => key)
}

async function readNotes(from: Transaction | typeof db, libraryUid: string) {
  const rows = await from
    .select({ uid: notes.uid, text: notes.text, question: notes.question, createdAt: notes.createdAt, paperUid: papers.uid })
    .from(notes)
    .innerJoin(libraries, eq(notes.libraryId, libraries.id))
    .leftJoin(notePapers, eq(notePapers.noteId, notes.id))
    .leftJoin(papers, eq(notePapers.paperId, papers.id))
    .where(eq(libraries.uid, libraryUid))
    .orderBy(desc(notes.id), asc(papers.id))
  const byUid = new Map<string, Omit<(typeof rows)[number], 'paperUid'> & { papers: string[] }>()
  for (const { paperUid, ...note } of rows) {
    const known = byUid.get(note.uid) ?? { ...note, papers: [] }
    if (paperUid) known.papers.push(paperUid)
    byUid.set(note.uid, known)
  }
  return [...byUid.values()]
}

/** Returns null, and saves nothing, if one of the papers is not in the library. */
export const saveNote = ({ libraryUid, text, question, paperUids }: NewNote): Promise<string | null> => change(async (tx) => {
  const wanted = [...new Set(paperUids)]
  const [library] = await tx.select({ id: libraries.id }).from(libraries).where(eq(libraries.uid, libraryUid))
  if (!library) return { result: null, libraries: [] }
  const from = wanted.length > 0 ? await tx.select({ id: papers.id }).from(papers).where(and(eq(papers.libraryId, library.id), inArray(papers.uid, wanted))) : []
  if (from.length < wanted.length) return { result: null, libraries: [] }
  const [note] = await tx.insert(notes).values({ uid: `note_${crypto.randomUUID().replaceAll('-', '')}`, libraryId: library.id, text, question }).returning()
  if (!note) throw new Error('The note was not saved.')
  if (from.length > 0) await tx.insert(notePapers).values(from.map((p) => ({ noteId: note.id, paperId: p.id })))
  return { result: note.uid, libraries: [libraryUid] }
})

const libraryOf = async (tx: Transaction, id: number) => (await tx.select({ uid: libraries.uid }).from(libraries).where(eq(libraries.id, id))).map((l) => l.uid)

/** Only the words change. The note keeps its papers, its question and its date. */
export const changeNote = (uid: string, text: string): Promise<boolean> => change(async (tx) => {
  const [note] = await tx.update(notes).set({ text }).where(eq(notes.uid, uid)).returning()
  return { result: Boolean(note), libraries: note ? await libraryOf(tx, note.libraryId) : [] }
})

export const deleteNote = (uid: string): Promise<boolean> => change(async (tx) => {
  const [note] = await tx.delete(notes).where(eq(notes.uid, uid)).returning()
  return { result: Boolean(note), libraries: note ? await libraryOf(tx, note.libraryId) : [] }
})

export const markRead = (paperUid: string, read: boolean): Promise<boolean> => change(async (tx) => {
  const [paper] = await tx.update(papers).set({ readAt: read ? new Date() : null }).where(eq(papers.uid, paperUid)).returning()
  return { result: Boolean(paper), libraries: paper ? await libraryOf(tx, paper.libraryId) : [] }
})

const findNext = async (libraryUid: string) => findNextPapers(libraryUid, await listPaperUids({ libraryUid }), NEXT_PAPERS)

export async function readMemory(libraryUid: string) {
  const [written, topics, all, next] = await Promise.all([
    readNotes(db, libraryUid),
    readNoteTopics(libraryUid),
    listPapers({ libraryUid }),
    findNext(libraryUid),
  ])
  return {
    notes: written.map((note) => ({ ...note, topics: (topics.get(note.uid) ?? []).map((t) => t.name) })),
    read: all.filter((p) => p.readAt).map((p) => p.uid),
    next,
    titles: new Map(all.map((p) => [p.uid, p.title])),
  }
}

export type Memory = Awaited<ReturnType<typeof readMemory>>

/** Notes that name a topic, or that the graph links to it. */
export const notesAbout = <N extends { text: string; topics: string[] }>(notes: N[], topic: string): N[] =>
  notes.filter((n) => toKey(n.text).includes(toKey(topic)) || n.topics.some((name) => entityKey(name) === entityKey(topic)))

export const readMemoryMap = async (libraryUid: string) => readMemoryGraph(libraryUid, await findNext(libraryUid))
