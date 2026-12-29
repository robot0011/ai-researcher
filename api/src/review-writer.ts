import { z } from 'zod'
import { type FoundSource, type NumberedSource, escapeMarkup } from './agent'
import { retryOnce } from './retry'
import { LLMError, parseReply } from './llm'
import { usesOnlyNumbersOf } from './numbers'
import { type TaskPaper, cellText, toTable } from './paper-tasks'
import type { Claim, Fact, Review, ReviewOptions } from './review'

// claims, themes and links --> one model writes sentences and names their claims --> code checks each sentence and adds the source numbers

const WRITER_SKILL = await Bun.file(new URL('skills/literature-review/write-review.md', import.meta.url)).text()

export interface WrittenReview {
  summary: string
  /** One text for each theme of the review. If no sentence of it could be used, a list of its findings. */
  themes: string[]
  /** The sources of all claims, numbered in the order the text cites them. */
  sources: NumberedSource[]
  /** Sentences left out because their claims do not support them. */
  left: number
  cost: number
}

interface WriterOptions {
  topic: string
  review: Review
  language: string
  generate: ReviewOptions['generate']
}

const sentenceShape = z.object({ text: z.string().trim().min(1).max(1200), claims: z.array(z.number().int()) })
const themeShape = z.object({ theme: z.number().int(), sentences: z.array(z.unknown()) })
const replyShape = z.object({ summary: z.array(z.unknown()), themes: z.array(z.unknown()) })

// More sources than this under one sentence cannot be checked by a reader.
const CLAIMS_PER_SENTENCE = 4

const evidenceOf = (c: Claim) => `${c.text} ${c.conditions ?? ''} ${c.quote} ${c.paper.title}`

/** The claims to show under a sentence. Every number keeps a claim that holds it, even if that makes more than four. */
function claimsToCite(text: string, claims: Claim[]): Claim[] {
  const holders = new Set((text.match(/\d+(?:[.,]\d+)*/g) ?? []).flatMap((number) => claims.find((c) => usesOnlyNumbersOf(number, evidenceOf(c))) ?? []))
  return [...holders, ...claims.filter((c) => !holders.has(c)).slice(0, Math.max(0, CLAIMS_PER_SENTENCE - holders.size))]
}

/** Gives every source one number, after the ones that are known. */
function numbering(sources: NumberedSource[] = []) {
  const numberOf = (source: FoundSource) => {
    const known = sources.find((s) => s.id === source.id)
    if (known) return known.number
    sources.push({ ...source, number: sources.length + 1 })
    return sources.length
  }
  return { sources, numberOf }
}

const NOT_WRITTEN = 'The text of this review could not be written this time. These are the findings as they were read in the papers.'
const PART_NOT_WRITTEN = 'The text of this part could not be written this time. These are its findings as they were read in the papers.'

const listTheme = (theme: Review['themes'][number], known: Map<number, Claim>, numberOf: (source: FoundSource) => number) =>
  theme.claims.flatMap((id) => known.get(id) ?? []).map((c) => `- **${cellText(c.paper.title)}**: ${c.text} [${numberOf(c.source)}]`).join('\n')

/** The findings themselves, for when the writer fails. Reading the papers took minutes, so that work is kept. */
export function listFindings({ claims, themes }: Review, cost: number): WrittenReview {
  const { sources, numberOf } = numbering()
  const known = new Map(claims.map((c) => [c.id, c]))
  const texts = themes.map((t) => listTheme(t, known, numberOf))
  claims.forEach((c) => numberOf(c.source))
  return { summary: NOT_WRITTEN, themes: texts, sources, left: 0, cost }
}

const RESULTS_PER_PAPER = 2

/** One row for each paper. Its sources that have no number yet are added to `sources`. */
export function writePaperTable(papers: TaskPaper[], { claims, facts, failed }: Review, sources: NumberedSource[]): string {
  const { numberOf } = numbering(sources)
  const show = (found: Fact | null) => (found ? `${cellText(found.text)} [${numberOf(found.source)}]` : 'Not stated')
  return toTable([['Paper', 'Method', 'Tested on', 'Result on this topic', 'Limitations'], ...papers.map((paper) => {
    const title = `**${cellText(paper.title)}**`
    if (failed.some((p) => p.uid === paper.uid)) return [title, ...Array<string>(4).fill('Could not be read')]
    const row = facts.get(paper.uid)
    const [method, tested, limitations] = row ? [show(row.method), show(row.tested_on), show(row.limitations)] : Array<string>(3).fill('Could not be read')
    const results = claims.filter((c) => c.paper.uid === paper.uid).slice(0, RESULTS_PER_PAPER).map(show).join(' ')
    return [title, method!, tested!, results || 'None', limitations!]
  })])
}

export async function writeReview({ topic, review: { claims, themes, links }, language, generate }: WriterOptions): Promise<WrittenReview> {
  let cost = 0
  const known = new Map(claims.map((c) => [c.id, c]))
  const { sources, numberOf } = numbering()

  const list = claims.map((c) => `<claim id="${c.id}" paper="${escapeMarkup(c.paper.title)}" conditions="${escapeMarkup(c.conditions ?? 'not stated')}">${escapeMarkup(c.text)}</claim>`)
  const prompt = [
    list.join('\n'),
    themes.map((t, i) => `<theme id="${i + 1}" claims="${t.claims.join(', ')}">${escapeMarkup(t.title)}</theme>`).join('\n'),
    links.map((l) => `<link claims="${l.from}, ${l.to}" relation="${l.kind}">${escapeMarkup(l.why)}</link>`).join('\n'),
    `Topic: ${topic}\nWrite in ${language}.`,
  ].filter(Boolean).join('\n\n')

  type Sentence = { text: string; claims: Claim[] }
  const tries: { summary: Sentence[]; texts: Sentence[][]; left: number }[] = []
  const write = async () => {
    // With thinking it once took longer than the two minutes a call may last.
    const reply = await generate('write-review', WRITER_SKILL, prompt, { think: false })
    cost += reply.cost
    const parsed = replyShape.safeParse(parseReply(reply.text))
    if (!parsed.success) throw new LLMError('The language model returned an unreadable reply.')
    let left = 0
    const usable = (items: unknown[]) => items.flatMap((item): Sentence[] => {
      const { text = '', claims: ids = [] } = sentenceShape.safeParse(item).data ?? {}
      const clean = text.replace(/\s*\[\d+(?:\s*,\s*\d+)*\]/g, '').replace(/\s+/g, ' ').trim()
      const used = [...new Set(ids)].flatMap((id) => known.get(id) ?? [])
      if (clean && used.length > 0 && usesOnlyNumbersOf(clean, `${topic} ${used.map(evidenceOf).join(' ')}`)) return [{ text: clean, claims: claimsToCite(clean, used) }]
      left++
      return []
    })
    const written = parsed.data.themes.flatMap((t) => themeShape.safeParse(t).data ?? [])
    const summary = usable(parsed.data.summary)
    const texts = themes.map((_, i) => usable(written.find((t) => t.theme === i + 1)?.sentences ?? []))
    if (summary.length === 0) throw new LLMError('No sentence of the summary could be based on the papers.')
    tries.unshift({ summary, texts, left })
    if (texts.some((t) => t.length === 0)) throw new LLMError('A part of the review has no usable sentence.')
  }

  const cite = (sentences: Sentence[]) => sentences.map((s) => `${s.text} ${[...new Set(s.claims.map((c) => numberOf(c.source)))].sort((a, b) => a - b).map((n) => `[${n}]`).join('')}`).join(' ')
  if (claims.length > 0) {
    await retryOnce(write).catch((error) => {
      if (!(error instanceof LLMError) || tries.length === 0) throw error
    })
  }
  const { summary, left } = tries[0] ?? { summary: [], left: 0 }
  const written = {
    summary: cite(summary),
    themes: themes.map((theme, i) => {
      const text = tries.map((t) => t.texts[i] ?? []).find((t) => t.length > 0)
      return text ? cite(text) : `${PART_NOT_WRITTEN}\n\n${listTheme(theme, known, numberOf)}`
    }),
  }
  claims.forEach((c) => numberOf(c.source))
  return { ...written, sources, left, cost }
}
