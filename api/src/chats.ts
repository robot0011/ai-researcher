import { and, asc, desc, eq, sql } from 'drizzle-orm'
import type { StoredPlan } from './answer-plan'
import { db } from './db'
import { forgetUnusedEntities } from './graph-memory'
import { chatTurns, chats, libraries } from './schema'

export interface StoredAnswer {
  role: 'assistant'
  content: string
  created_at: string
  [field: string]: unknown
}

interface Turn {
  libraryUid?: string | null
  /** The chat to continue. A chat that is gone or belongs to another library starts a new one. */
  chatUid?: string | null
  question: string
  answer: StoredAnswer
  memoryKey?: string | null
}

/** Saves a question with its answer and returns the chat and the turn it went to. Without a library there is nothing to list it under. */
export async function saveTurn({ libraryUid, chatUid, question, answer, memoryKey }: Turn): Promise<{ chatUid: string; turnId: number } | null> {
  if (!libraryUid) return null
  return db.transaction(async (tx) => {
    const [library] = await tx.select({ id: libraries.id }).from(libraries).where(eq(libraries.uid, libraryUid))
    if (!library) return null
    const [existing] = chatUid
      ? await tx.update(chats).set({ updatedAt: sql`now()` }).where(and(eq(chats.uid, chatUid), eq(chats.libraryId, library.id))).returning()
      : []
    const [chat] = existing ? [existing] : await tx
      .insert(chats)
      .values({ uid: `chat_${crypto.randomUUID().replaceAll('-', '')}`, libraryId: library.id, title: question.replace(/\s+/g, ' ').trim().slice(0, 120) })
      .returning()
    if (!chat) throw new Error('The chat was not saved.')
    const [turn] = await tx.insert(chatTurns).values({ chatId: chat.id, question, answer, memoryKey }).returning({ id: chatTurns.id })
    if (!turn) throw new Error('The question was not saved.')
    return { chatUid: chat.uid, turnId: turn.id }
  })
}

// A plan that waits for the user is the answer of its turn, so it is still there after the page was closed.
const planField = (name: 'uid' | 'status') => sql<string>`${chatTurns.answer}->'plan'->>${sql.raw(`'${name}'`)}`
const withStatus = (status: StoredPlan['status']) => sql`jsonb_set(${chatTurns.answer}, '{plan,status}', to_jsonb(${status}::text))`

/** Moves a plan from one status to the next. Null if it was not in the first one, so a plan never runs twice. */
export async function movePlan(uid: string, from: StoredPlan['status'], to: StoredPlan['status']) {
  const [turn] = await db
    .update(chatTurns)
    .set({ answer: withStatus(to) })
    .where(and(eq(planField('uid'), uid), eq(planField('status'), from)))
    .returning({ chatId: chatTurns.chatId, answer: chatTurns.answer })
  if (!turn) return null
  const [chat] = await db.select({ uid: chats.uid, libraryUid: libraries.uid }).from(chats).innerJoin(libraries, eq(chats.libraryId, libraries.id)).where(eq(chats.id, turn.chatId))
  if (!chat) return null
  return { chatUid: chat.uid, libraryUid: chat.libraryUid, steps: turn.answer.steps, cost: turn.answer.cost, plan: turn.answer.plan as StoredPlan }
}

/** Puts the answer in the place of the plan. */
export async function finishPlan(uid: string, answer: StoredAnswer) {
  const saved = await db.update(chatTurns).set({ answer }).where(eq(planField('uid'), uid)).returning({ chatId: chatTurns.chatId })
  if (saved[0]) await db.update(chats).set({ updatedAt: sql`now()` }).where(eq(chats.id, saved[0].chatId))
}

/** A plan that was running when the API stopped can be started again. */
export const releaseInterruptedPlans = () => db.update(chatTurns).set({ answer: withStatus('waiting') }).where(eq(planField('status'), 'running'))

const HINT_MESSAGES = 3
const HINT_LENGTH = 200

/** The start of the last questions of a chat, oldest first. Empty for a new chat, or one of another library. */
export async function recentQuestions(chatUid?: string | null, libraryUid?: string | null): Promise<string[]> {
  if (!chatUid || !libraryUid) return []
  const turns = await db
    .select({ question: chatTurns.question })
    .from(chatTurns)
    .innerJoin(chats, eq(chatTurns.chatId, chats.id))
    .innerJoin(libraries, eq(chats.libraryId, libraries.id))
    .where(and(eq(chats.uid, chatUid), eq(libraries.uid, libraryUid)))
    .orderBy(desc(chatTurns.id))
    .limit(HINT_MESSAGES)
  return turns.reverse().map((turn) => turn.question.replace(/\s+/g, ' ').slice(0, HINT_LENGTH))
}

export const listChats = (libraryUid: string) =>
  db
    .select({ uid: chats.uid, title: chats.title, updatedAt: chats.updatedAt })
    .from(chats)
    .innerJoin(libraries, eq(chats.libraryId, libraries.id))
    .where(eq(libraries.uid, libraryUid))
    .orderBy(desc(chats.updatedAt), desc(chats.id))

export async function readChat(uid: string) {
  const [chat] = await db
    .select({ id: chats.id, uid: chats.uid, title: chats.title, libraryUid: libraries.uid })
    .from(chats)
    .innerJoin(libraries, eq(chats.libraryId, libraries.id))
    .where(eq(chats.uid, uid))
  if (!chat) return null
  const turns = await db.select().from(chatTurns).where(eq(chatTurns.chatId, chat.id)).orderBy(asc(chatTurns.id))
  return { ...chat, turns }
}

/** What the app remembers from this chat goes with it. */
export async function deleteChat(uid: string): Promise<boolean> {
  const deleted = await db.delete(chats).where(eq(chats.uid, uid)).returning({ id: chats.id })
  await forgetUnusedEntities()
  return deleted.length > 0
}
