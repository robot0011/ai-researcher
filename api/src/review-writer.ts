import { z } from 'zod'
import { type NumberedSource, escapeMarkup } from './agent'
import { retryOnce } from './extract'
import { LLMError, parseReply } from './llm'
import type { Claim, Review, ReviewOptions } from './review'

// claims, themes and links --> one model writes sentences and names their claims --> code checks each sentence and adds the source numbers

const WRITER_SKILL = await Bun.file(new URL('skills/literature-review/write-review.md', import.meta.url)).text()

export interface WrittenReview {
  summary: string
  /** One text for each theme of the review. Empty if no sentence of it could be used. */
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

// "1,200" is a thousand in English and a little over one in Indonesian, so both readings count.
const readingsOf = (number: string) => [Number(number.replace(',', '.')), ...(/^\d{1,3}([.,]\d{3})+$/.test(number) ? [Number(number.replace(/[.,]/g, ''))] : [])]
const numbersIn = (text: string) => (text.match(/\d+(?:[.,]\d+)*/g) ?? []).map(readingsOf)

/** A wrong number is the mistake that a reader of the review is least likely to notice. */
export function usesOnlyNumbersOf(text: string, source: string): boolean {
  const known = new Set(numbersIn(source).flat())
  return numbersIn(text).every((readings) => readings.some((n) => known.has(n)))
}

const evidenceOf = (c: Claim) => `${c.text} ${c.conditions ?? ''} ${c.quote} ${c.paper.title}`

/** The claims to show under a sentence. Every number keeps a claim that holds it, even if that makes more than four. */
function claimsToCite(text: string, claims: Claim[]): Claim[] {
  const holders = new Set((text.match(/\d+(?:[.,]\d+)*/g) ?? []).flatMap((number) => claims.find((c) => usesOnlyNumbersOf(number, evidenceOf(c))) ?? []))
  return [...holders, ...claims.filter((c) => !holders.has(c)).slice(0, Math.max(0, CLAIMS_PER_SENTENCE - holders.size))]
}

export async function writeReview({ topic, review: { claims, themes, links }, language, generate }: WriterOptions): Promise<WrittenReview> {
  let cost = 0
  const known = new Map(claims.map((c) => [c.id, c]))
  const sources = new Map<string, NumberedSource>()
  const numberOf = ({ source }: Claim) => {
    const numbered = sources.get(source.id) ?? { ...source, number: sources.size + 1 }
    sources.set(source.id, numbered)
    return numbered.number
  }

  const list = claims.map((c) => `<claim id="${c.id}" paper="${escapeMarkup(c.paper.title)}" conditions="${escapeMarkup(c.conditions ?? 'not stated')}">${escapeMarkup(c.text)}</claim>`)
  const prompt = [
    list.join('\n'),
    themes.map((t, i) => `<theme id="${i + 1}" claims="${t.claims.join(', ')}">${escapeMarkup(t.title)}</theme>`).join('\n'),
    links.map((l) => `<link claims="${l.from}, ${l.to}" relation="${l.kind}">${escapeMarkup(l.why)}</link>`).join('\n'),
    `Topic: ${topic}\nWrite in ${language}.`,
  ].filter(Boolean).join('\n\n')

  type Sentence = { text: string; claims: Claim[] }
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
    return { summary, texts, left }
  }

  const cite = (sentences: Sentence[]) => sentences.map((s) => `${s.text} ${[...new Set(s.claims.map(numberOf))].sort((a, b) => a - b).map((n) => `[${n}]`).join('')}`).join(' ')
  const { summary, texts, left } = claims.length > 0 ? await retryOnce(write) : { summary: [], texts: [], left: 0 }
  const written = { summary: cite(summary), themes: texts.map(cite) }
  claims.forEach(numberOf)
  return { ...written, sources: [...sources.values()], left, cost }
}
