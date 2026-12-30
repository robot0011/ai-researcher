import { and, desc, eq, sql } from 'drizzle-orm'
import type { AgentEvent } from './agent'
import { isByHand, joinSources, replaceBlocks, toBlocks } from './blocks'
import type { StoredAnswer } from './chats'
import type { Citation } from './citations'
import { db } from './db'
import { EditRefused, type Suggestion, suggestEdit } from './file-editor'
import { generate } from './llm'
import type { PaperTask } from './paper-tasks'
import { chatTurns, chats, libraries, projectFiles } from './schema'
import { findPassages } from './search'
import { observeAgent } from './tracing'

// What the user keeps of a project: comparisons, gaps, reviews, research plans and answers of the chat, with their sources. The user can change the text.
// No chat reads a file, because its text can be the user's own.

export type FileKind = PaperTask | 'review' | 'proposal' | 'answer'

type NewFile = Pick<typeof projectFiles.$inferInsert, 'libraryId' | 'kind' | 'title' | 'content' | 'sources' | 'review' | 'createdAt' | 'updatedAt'>

export const blockTexts = (content: string) => toBlocks(content).map((b) => b.text)

/** `checked` are the blocks that passed the checks of the app. All of them, if nothing else is said. */
export async function createFile(file: NewFile, checked = blockTexts(file.content), database: Pick<typeof db, 'insert'> = db) {
  const [saved] = await database.insert(projectFiles).values({ ...file, checked, uid: `file_${crypto.randomUUID().replaceAll('-', '')}` }).returning({ uid: projectFiles.uid })
  if (!saved) throw new Error('The file was not saved.')
  return saved.uid
}

/** Finds the answer in the saved chat, so a file never holds text or sources that only the request names. */
export async function findSavedAnswer(chatUid: string, createdAt: string) {
  const [turn] = await db
    .select({ turnId: chatTurns.id, libraryId: chats.libraryId, question: chatTurns.question, answer: chatTurns.answer })
    .from(chatTurns)
    .innerJoin(chats, eq(chatTurns.chatId, chats.id))
    .where(and(eq(chats.uid, chatUid), eq(sql`${chatTurns.answer}->>'created_at'`, createdAt)))
  if (!turn) return null
  return { ...turn, answer: turn.answer as StoredAnswer }
}

/** Keeps the answer that the user picked, and lets the chat know. Null for an answer without sources. */
export async function saveAnswer({ turnId, libraryId, question, answer }: NonNullable<Awaited<ReturnType<typeof findSavedAnswer>>>): Promise<string | null> {
  const uid = await keepAnswer(libraryId, question, answer)
  if (uid && uid !== answer.file_uid) await db.update(chatTurns).set({ answer: { ...answer, file_uid: uid } }).where(eq(chatTurns.id, turnId))
  return uid
}

/** Makes a file of an answer that has sources, unless it already is one. */
export async function keepAnswer(libraryId: number, question: string, answer: StoredAnswer): Promise<string | null> {
  const { task, kind, citations = [], file_uid: known } = answer as StoredAnswer & { task?: PaperTask; citations?: Citation[]; file_uid?: string }
  if (citations.length === 0 || (kind && kind !== 'web')) return null
  if (known && (await readFile(known))) return known
  return createFile({ libraryId, kind: task ?? 'answer', title: question.replace(/\s+/g, ' ').trim().slice(0, 120), content: answer.content, sources: citations })
}

export const listFiles = (libraryUid: string) =>
  db
    .select({ uid: projectFiles.uid, kind: projectFiles.kind, title: projectFiles.title, updatedAt: projectFiles.updatedAt })
    .from(projectFiles)
    .innerJoin(libraries, eq(projectFiles.libraryId, libraries.id))
    .where(eq(libraries.uid, libraryUid))
    .orderBy(desc(projectFiles.updatedAt), desc(projectFiles.id))

export async function readFile(uid: string) {
  const [found] = await db
    .select({ file: projectFiles, libraryUid: libraries.uid })
    .from(projectFiles)
    .innerJoin(libraries, eq(projectFiles.libraryId, libraries.id))
    .where(eq(projectFiles.uid, uid))
  if (!found) return null
  const { file, libraryUid } = found
  return { ...file, libraryUid, blocks: toBlocks(file.content).map(({ text }) => ({ text, byHand: isByHand(text, file.checked) })) }
}

/** False if the file is gone or was changed since this version, for example in another window. */
export async function changeFile(uid: string, version: number, change: Partial<Pick<typeof projectFiles.$inferInsert, 'title' | 'content' | 'sources' | 'checked'>>) {
  // A suggestion names blocks of the text it was made for.
  const outdated = change.content !== undefined && { suggestion: null }
  const saved = await db
    .update(projectFiles)
    .set({ ...change, ...outdated, version: version + 1, updatedAt: sql`now()` })
    .where(and(eq(projectFiles.uid, uid), eq(projectFiles.version, version)))
    .returning({ id: projectFiles.id })
  return saved.length > 0
}

export const deleteFile = async (uid: string) => (await db.delete(projectFiles).where(eq(projectFiles.uid, uid)).returning({ id: projectFiles.id })).length > 0

type StoredFile = NonNullable<Awaited<ReturnType<typeof readFile>>>

const EDIT_PASSAGES = 8

/** Asks the AI to change the blocks `from` to `to`, and keeps the result as a suggestion. The trace gets no text: a file holds what the papers say, and what the user wrote. */
export async function* suggestChange(file: StoredFile, { from, to, instruction }: { from: number; to: number; instruction: string }, signal?: AbortSignal): AsyncGenerator<Exclude<AgentEvent, { type: 'answer' }>> {
  const picked = file.blocks.slice(from, to + 1)
  const all = toBlocks(file.content)
  const before = file.content.slice(all[from]!.start, all[to]!.end)
  let result: Omit<Suggestion, 'uid' | 'from' | 'to' | 'instruction' | 'before'> | EditRefused | undefined
  yield* observeAgent('edit-file', { metadata: { kind: file.kind, blocks: picked.length } }, signal, async function* (agent) {
    try {
      result = yield* suggestEdit({
        before, instruction,
        byHand: picked.filter((b) => b.byHand).map((b) => b.text),
        sources: file.sources,
        search: async (query) => (await findPassages(query, { libraryUid: file.libraryUid }, EDIT_PASSAGES)).matches.map(({ uid, ...p }) => ({ id: uid, ...p })),
        generate: (name, system, user, { think }) => generate(name, system, user, { json: true, think, signal }),
      })
      agent.update({ output: { characters: result.after.length, newSources: result.added.length } })
    } catch (error) {
      if (!(error instanceof EditRefused)) throw error
      result = error
      agent.update({ level: 'WARNING', statusMessage: 'Refused by a check.' })
    }
  })
  if (!result || result instanceof EditRefused) throw result ?? new Error('The edit ended without a result.')
  signal?.throwIfAborted()
  const suggestion = { uid: `edit_${crypto.randomUUID().replaceAll('-', '')}`, from, to, instruction, before, ...result }
  const saved = await db.update(projectFiles).set({ suggestion }).where(and(eq(projectFiles.uid, file.uid), eq(projectFiles.version, file.version))).returning({ id: projectFiles.id })
  if (saved.length === 0) throw new EditRefused('The file was changed while the AI was writing, so its edit no longer fits.')
}

/** Puts the suggestion in the text. False if it is no longer there. */
export async function acceptSuggestion(uid: string, suggestionUid: string) {
  const file = await readFile(uid)
  if (file?.suggestion?.uid !== suggestionUid) return false
  const { from, to, after, added, checked } = file.suggestion
  return changeFile(uid, file.version, {
    content: replaceBlocks(file.content, from, to, after),
    sources: joinSources(file.sources, added).sources,
    checked: [...new Set([...file.checked, ...checked])],
  })
}

export const refuseSuggestion = async (uid: string, suggestionUid: string) =>
  (await db.update(projectFiles).set({ suggestion: null }).where(and(eq(projectFiles.uid, uid), eq(sql`${projectFiles.suggestion}->>'uid'`, suggestionUid))).returning({ id: projectFiles.id })).length > 0
