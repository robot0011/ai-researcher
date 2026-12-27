import { desc, eq } from 'drizzle-orm'
import type { NumberedSource } from './agent'
import { db } from './db'
import { nameLanguage } from './literature'
import { generate } from './llm'
import type { TaskPaper } from './paper-tasks'
import { type ClaimLink, type ReviewOptions, type ReviewStep, planQuestions, reviewPapers } from './review'
import { writeReview } from './review-writer'
import { libraries, reviews } from './schema'
import { openForReview } from './search'
import { observeAgent } from './tracing'

/** A finished review as it is stored. The claims stay apart from the text, so they can be checked, asked about and extended later. */
export interface StoredReview {
  language: string
  questions: string[]
  summary: string
  themes: { title: string; text: string; claims: number[] }[]
  claims: { id: number; paper: string; question: number; text: string; conditions: string | null; quote: string; source: number }[]
  links: ClaimLink[]
  sources: NumberedSource[]
  papers: TaskPaper[]
  silent: TaskPaper[]
  failed: TaskPaper[]
  /** Claims, links and sentences that did not pass a check. */
  dropped: { claims: number; links: number; sentences: number }
  cost: number
}

export type ReviewEvent = ReviewStep | { type: 'review'; review: StoredReview }

const toPaper = ({ uid, title }: TaskPaper) => ({ uid, title })

/** Reads the papers for one topic and writes the review. The trace gets titles, pages and counts, never what the papers say. */
export const runReview = (topic: string, papers: TaskPaper[], { signal }: { signal?: AbortSignal } = {}): AsyncGenerator<ReviewEvent> =>
  observeAgent('write-literature-review', { input: topic, metadata: { papers: papers.map((p) => p.title) } }, signal, async function* (agent) {
    // Credit is held back for the longest possible reply, and up to five readers ask at once.
    // Coding Portal cuts a call off after two minutes, and linking papers without reasoning found no links.
    const ask: ReviewOptions['generate'] = (name, system, user, { think }) => generate(name, system, user, { json: true, openRouter: true, think, maxTokens: think ? 12_000 : name === 'write-review' ? 6_000 : 2_500, signal })

    yield { type: 'calls', calls: [{ id: 'plan', tool: 'plan_questions', input: topic }] }
    const [{ language, cost: languageCost }, plan] = await Promise.all([nameLanguage(topic, signal), planQuestions(topic, ask)])
    yield { type: 'results', results: [{ id: 'plan', found: plan.questions.length, added: plan.questions.length }] }

    const review = yield* reviewPapers({ topic, questions: plan.questions, papers, language, openPaper: openForReview, generate: ask, signal })
    signal?.throwIfAborted()

    yield { type: 'calls', calls: [{ id: 'write', tool: 'write_review', input: topic }] }
    const written = await writeReview({ topic, review, language, generate: ask })
    yield { type: 'results', results: [{ id: 'write', found: review.themes.length, added: review.themes.length }] }

    const numbers = new Map(written.sources.map((s) => [s.id, s.number]))
    const dropped = { claims: review.dropped, links: review.unconfirmed, sentences: written.left }
    agent.update({ output: { claims: review.claims.length, themes: review.themes.length, links: review.links.length, dropped } })
    yield {
      type: 'review',
      review: {
        language,
        questions: plan.questions,
        summary: written.summary,
        themes: review.themes.map((t, i) => ({ ...t, text: written.themes[i] ?? '' })),
        claims: review.claims.map(({ paper, source, ...c }) => ({ ...c, paper: paper.uid, source: numbers.get(source.id) as number })),
        links: review.links,
        sources: written.sources,
        papers: papers.map(toPaper),
        silent: review.silent.map(toPaper),
        failed: review.failed.map(toPaper),
        dropped,
        cost: languageCost + plan.cost + review.cost + written.cost,
      },
    }
  })

export async function saveReview(libraryUid: string, topic: string, content: StoredReview) {
  const [library] = await db.select({ id: libraries.id }).from(libraries).where(eq(libraries.uid, libraryUid))
  if (!library) throw new Error('The library of this review is gone.')
  const [saved] = await db.insert(reviews).values({ uid: `review_${crypto.randomUUID().replaceAll('-', '')}`, libraryId: library.id, topic, content }).returning()
  if (!saved) throw new Error('The review was not saved.')
  return { ...saved, libraryUid }
}

export const listReviews = (libraryUid: string) =>
  db
    .select({ uid: reviews.uid, topic: reviews.topic, createdAt: reviews.createdAt })
    .from(reviews)
    .innerJoin(libraries, eq(reviews.libraryId, libraries.id))
    .where(eq(libraries.uid, libraryUid))
    .orderBy(desc(reviews.id))

export async function readReview(uid: string) {
  const [found] = await db
    .select({ uid: reviews.uid, topic: reviews.topic, content: reviews.content, createdAt: reviews.createdAt, libraryUid: libraries.uid })
    .from(reviews)
    .innerJoin(libraries, eq(reviews.libraryId, libraries.id))
    .where(eq(reviews.uid, uid))
  return found ?? null
}

export const deleteReview = async (uid: string) => (await db.delete(reviews).where(eq(reviews.uid, uid)).returning({ id: reviews.id })).length > 0
