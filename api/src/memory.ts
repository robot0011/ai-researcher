import { and, asc, desc, eq, inArray } from 'drizzle-orm'
import { db } from './db'
import { toKey } from './names'
import { libraries, notePapers, notes, papers } from './schema'
import { listPapers } from './search'

// The long memory of a library: notes the user wrote and papers they marked as read. Only the user adds to it, never a model.

interface NewNote {
  libraryUid: string
  text: string
  question: string | null
  paperUids: string[]
}

async function readNotes(libraryUid: string) {
  const rows = await db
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
export const saveNote = ({ libraryUid, text, question, paperUids }: NewNote): Promise<string | null> => db.transaction(async (tx) => {
  const wanted = [...new Set(paperUids)]
  const [library] = await tx.select({ id: libraries.id }).from(libraries).where(eq(libraries.uid, libraryUid))
  if (!library) return null
  const from = wanted.length > 0 ? await tx.select({ id: papers.id }).from(papers).where(and(eq(papers.libraryId, library.id), inArray(papers.uid, wanted))) : []
  if (from.length < wanted.length) return null
  const [note] = await tx.insert(notes).values({ uid: `note_${crypto.randomUUID().replaceAll('-', '')}`, libraryId: library.id, text, question }).returning()
  if (!note) throw new Error('The note was not saved.')
  if (from.length > 0) await tx.insert(notePapers).values(from.map((p) => ({ noteId: note.id, paperId: p.id })))
  return note.uid
})

/** Only the words change. The note keeps its papers, its question and its date. */
export const changeNote = async (uid: string, text: string): Promise<boolean> =>
  (await db.update(notes).set({ text }).where(eq(notes.uid, uid)).returning({ id: notes.id })).length > 0

export const deleteNote = async (uid: string): Promise<boolean> =>
  (await db.delete(notes).where(eq(notes.uid, uid)).returning({ id: notes.id })).length > 0

export const markRead = async (paperUid: string, read: boolean): Promise<boolean> =>
  (await db.update(papers).set({ readAt: read ? new Date() : null }).where(eq(papers.uid, paperUid)).returning({ id: papers.id })).length > 0

export async function readMemory(libraryUid: string) {
  const [written, all] = await Promise.all([readNotes(libraryUid), listPapers({ libraryUid })])
  return { notes: written, read: all.filter((p) => p.readAt).map((p) => p.uid), titles: new Map(all.map((p) => [p.uid, p.title])) }
}

export type Memory = Awaited<ReturnType<typeof readMemory>>

export const notesAbout = <N extends { text: string }>(notes: N[], topic: string): N[] => notes.filter((n) => toKey(n.text).includes(toKey(topic)))
