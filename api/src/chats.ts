import { and, asc, desc, eq } from 'drizzle-orm'
import { db } from './db'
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
}

/** Saves a question with its answer and returns the chat it went to. Without a library there is nothing to list it under. */
export async function saveTurn({ libraryUid, chatUid, question, answer }: Turn): Promise<string | null> {
  if (!libraryUid) return null
  return db.transaction(async (tx) => {
    const [library] = await tx.select({ id: libraries.id }).from(libraries).where(eq(libraries.uid, libraryUid))
    if (!library) return null
    const [existing] = chatUid
      ? await tx.update(chats).set({ updatedAt: new Date() }).where(and(eq(chats.uid, chatUid), eq(chats.libraryId, library.id))).returning()
      : []
    const [chat] = existing ? [existing] : await tx
      .insert(chats)
      .values({ uid: `chat_${crypto.randomUUID().replaceAll('-', '')}`, libraryId: library.id, title: question.replace(/\s+/g, ' ').trim().slice(0, 120) })
      .returning()
    if (!chat) throw new Error('The chat was not saved.')
    await tx.insert(chatTurns).values({ chatId: chat.id, question, answer })
    return chat.uid
  })
}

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

export const deleteChat = async (uid: string) => (await db.delete(chats).where(eq(chats.uid, uid)).returning({ id: chats.id })).length > 0
