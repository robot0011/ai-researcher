import { eq } from 'drizzle-orm'
import type { NumberedSource } from './agent'
import { citedNumbers } from './answer-writer'
import { isByHand, joinSources } from './blocks'
import { type Citation, citationJson } from './citations'
import { db } from './db'
import { nameLanguage } from './literature'
import { generate } from './llm'
import type { PaperTask, TaskPaper } from './paper-tasks'
import { type FileKind, blockTexts, createFile } from './project-files'
import { type ClaimLink, type ReviewOptions, type ReviewStep, planQuestions, reviewPapers } from './review'
import { writeReview } from './review-writer'
import { reviews } from './schema'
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

/** What a file keeps of a review apart from its text. */
export interface ReviewEvidence extends Pick<StoredReview, 'questions' | 'links' | 'dropped' | 'cost'> {
  themes: { title: string; claims: number[] }[]
  claims: (Omit<StoredReview['claims'][number], 'paper'> & { paper_uid: string })[]
  papers: ReviewedPaper[]
  silent: ReviewedPaper[]
  failed: ReviewedPaper[]
}

interface ReviewedPaper {
  paper_uid: string
  title: string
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

interface WithFile {
  kind: FileKind
  title: string
  content: string
  sources: Citation[]
  checked: string[]
}

const toEvidence = ({ questions, links, dropped, cost, themes, claims, papers, silent, failed }: StoredReview): ReviewEvidence => {
  const named = ({ uid, title }: TaskPaper) => ({ paper_uid: uid, title })
  return {
    questions, links, dropped, cost,
    themes: themes.map(({ title, claims }) => ({ title, claims })),
    claims: claims.map(({ paper, ...c }) => ({ ...c, paper_uid: paper })),
    papers: papers.map(named), silent: silent.map(named), failed: failed.map(named),
  }
}

const SECTION: Record<PaperTask, string> = { compare: 'Comparison', gaps: 'Research gaps' }
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()

/** The review as one text, and its summary for the chat. Saved comparisons and gaps follow the themes as they are, so no model can change what was checked in them. */
export function toReviewFile(topic: string, review: StoredReview, files: WithFile[] = []) {
  const nothing = review.claims.length === 0 ? 'These papers report no results on this topic, so there is nothing to review.' : null
  const parts = nothing
    ? [nothing]
    : [`## In short\n\n${review.summary}`, ...review.themes.filter((t) => t.text).map((t) => `## ${oneLine(t.title)}\n\n${t.text}`)]
  const checked = parts.flatMap(blockTexts)
  let sources = review.sources.map(citationJson)
  const summary = nothing ?? review.summary
  const short = { content: summary, citations: sources.filter((s) => citedNumbers(summary).has(s.number)) }
  for (const file of files) {
    const joined = joinSources(sources, file.sources)
    sources = joined.sources
    // The headings of the file belong below its own heading here.
    const adapt = (text: string) => joined.renumber(text).replace(/^#{1,2}(?=\s)/gm, '###')
    const heading = `## ${SECTION[file.kind as PaperTask]}: ${oneLine(file.title)}`
    parts.push(`${heading}\n\n${adapt(file.content)}`)
    checked.push(heading, ...blockTexts(file.content).filter((text) => !isByHand(text, file.checked)).map(adapt))
  }
  return { file: { kind: 'review' as const, title: topic, content: parts.join('\n\n'), sources, review: toEvidence(review) }, checked, short }
}

/** Reviews had a table of their own before there were files. Returns how many were moved. */
export async function moveOldReviews(): Promise<number> {
  const old = await db.select().from(reviews)
  for (const { id, libraryId, topic, content, createdAt } of old) {
    const { file, checked } = toReviewFile(topic, content)
    await db.transaction(async (tx) => {
      await createFile({ ...file, libraryId, createdAt, updatedAt: createdAt }, checked, tx)
      await tx.delete(reviews).where(eq(reviews.id, id))
    })
  }
  return old.length
}
