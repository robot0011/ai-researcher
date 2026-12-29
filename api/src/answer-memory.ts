import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm'
import type { StoredAnswer } from './chats'
import { db } from './db'
import { env } from './env'
import { chatTurns, chunks, libraries, memoryFacts, papers } from './schema'
import { FACTS_STEP, MEMORY_TOOL } from './tools'
import { WEB_TOOL } from './web'

// question --> key of the question, the papers and the remembered facts as they are now --> the newest answer saved under that key, or none
// A paper that is added, removed or indexed again changes the key, so an old answer is not found any more.

const WEB_ANSWER_HOURS = 24

interface Asked {
  question: string
  mode: 'auto' | 'agent'
  libraryUid?: string | null
  paperUid?: string | null
}

// Only case, spaces and marks at the end may differ. "The batch size of REALM" and "of DPR" are too much alike to match by meaning.
const normalize = (question: string) => question.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim().replace(/[\s?!.]+$/, '')

/** Null when the answer may not be remembered. A message of one or two words takes its language from the chat, so it can need another answer. */
export async function answerKey({ question, mode, libraryUid, paperUid }: Asked): Promise<string | null> {
  const asked = normalize(question)
  if (!libraryUid || asked.split(' ').length <= 2) return null
  const read = await db
    .select({ uid: papers.uid, lastChunk: sql<number>`max(${chunks.id})` })
    .from(papers)
    .innerJoin(libraries, eq(papers.libraryId, libraries.id))
    .innerJoin(chunks, eq(chunks.paperId, papers.id))
    .where(and(eq(libraries.uid, libraryUid), eq(papers.status, 'indexed')))
    .groupBy(papers.uid)
    .orderBy(papers.uid)
  const facts = await db.select({ id: memoryFacts.id }).from(memoryFacts).innerJoin(libraries, eq(memoryFacts.libraryId, libraries.id))
    .where(and(eq(libraries.uid, libraryUid), isNull(memoryFacts.invalidAt))).orderBy(asc(memoryFacts.id))
  const parts = [asked, mode, libraryUid, paperUid ?? null, env.chatModel, read.map((p) => [p.uid, p.lastChunk]), facts.map((f) => f.id)]
  return new Bun.CryptoHasher('sha256').update(JSON.stringify(parts)).digest('hex')
}

/** Keeps only finished answers from the papers or the web. One that used the user's notes would be wrong once they change, and one that mixes papers and web grows old like the web. */
export function mayRemember(answer: StoredAnswer): boolean {
  const steps = Array.isArray(answer.steps) ? (answer.steps as { id: string; tool: string; error?: string }[]) : []
  const finished = !answer.stopped && !steps.some((s) => s.error || (s.tool === MEMORY_TOOL && s.id !== FACTS_STEP.id))
  return finished && (answer.kind === 'web' || (!answer.kind && !answer.missing && !steps.some((s) => s.tool === WEB_TOOL)))
}

export async function findAnswer(key: string): Promise<StoredAnswer | null> {
  const [turn] = await db
    .select({ answer: chatTurns.answer })
    .from(chatTurns)
    .where(and(
      eq(chatTurns.memoryKey, key),
      sql`(${chatTurns.answer}->>'kind' is distinct from 'web' or ${chatTurns.createdAt} > now() - make_interval(hours => ${WEB_ANSWER_HOURS}))`,
    ))
    .orderBy(desc(chatTurns.id))
    .limit(1)
  return turn?.answer ?? null
}
