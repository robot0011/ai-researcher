import { z } from 'zod'
import { type FoundSource, describeSource, escapeMarkup } from './agent'
import { retryOnce } from './extract'
import { LLMError, parseReply } from './llm'
import { toLetters } from './ontology'
import { type TaskPaper, inParallel } from './paper-tasks'

// topic --> one reader for each paper --> code checks every quote --> one model links the claims --> another look at each link next to its passages
// The files in skills/literature-review say what to note and how to link. The order and the checks are code.

const skill = (name: string) => Bun.file(new URL(`skills/literature-review/${name}.md`, import.meta.url)).text()
const READER_SKILL = await skill('read-paper')
const LINK_SKILL = await skill('link-claims')
const CHECK_SKILL = await skill('check-links')

const READERS_AT_ONCE = 5
const MOST_CLAIMS = 5
const SHORTEST_QUOTE = 15
// The reply for 16 pairs at once was longer than the model may write.
const PAIRS_PER_CHECK = 4
const MOST_PAIRS = 20

export interface Claim {
  id: number
  paper: TaskPaper
  text: string
  conditions: string | null
  quote: string
  source: FoundSource
}

export interface ClaimLink {
  from: number
  to: number
  /** "conditions": the results differ, and so do the model, data or set-up. */
  kind: 'supports' | 'contradicts' | 'conditions'
  why: string
}

export interface Review {
  claims: Claim[]
  themes: { title: string; claims: number[] }[]
  links: ClaimLink[]
  /** Claims without a real quote. */
  dropped: number
  /** Links that the passages did not confirm. */
  unconfirmed: number
  /** Papers that were read and say nothing about the topic. */
  silent: TaskPaper[]
  failed: TaskPaper[]
  cost: number
}

export interface ReviewOptions {
  topic: string
  papers: TaskPaper[]
  openPaper: (paperUid: string, topic: string) => Promise<FoundSource[]>
  generate: (name: string, system: string, user: string, options: { think: boolean }) => Promise<{ text: string; cost: number }>
}

const line = z.string().trim().min(1).max(600)
const claimShape = z.object({ claim: line, conditions: line.nullish(), quote: z.string().max(2000) })
const pairShape = z.object({ from: z.number().int(), to: z.number().int() })
const sideShape = z.object({ change: line, effect: line, measured: z.boolean() })
const checkShape = z.object({ pair: z.number().int(), first: sideShape, second: sideShape, same_change: z.boolean(), same_effect: z.boolean(), comparable: z.boolean(), why: line })
const themeShape = z.object({ title: line, claims: z.array(z.number().int()) })

const isTemporary = (error: unknown) => error instanceof LLMError || (error instanceof Error && error.name === 'TimeoutError')

function readList<T>(reply: Record<string, unknown>, key: string, shape: z.ZodType<T>): T[] {
  const items = reply[key]
  if (!Array.isArray(items)) throw new LLMError('The language model returned an unreadable reply.')
  return items.flatMap((item) => shape.safeParse(item).data ?? [])
}

/** The passage that holds all of the quote. The model shortens long quotes with dots. */
function findQuote(quote: string, passages: FoundSource[]): FoundSource | undefined {
  const parts = quote.split(/\.{3}|…/).map(toLetters).filter(Boolean)
  if (parts.join('').length < SHORTEST_QUOTE) return undefined
  return passages.find(({ text }) => parts.every((part) => toLetters(text).includes(part)))
}

/** The model says what each passage shows, and the kind of link follows from that. Asked for the kind itself, it called almost everything support. */
export async function checkLinks(links: Pick<ClaimLink, 'from' | 'to'>[], claims: Map<number, Claim>, ask: (system: string, user: string) => Promise<Record<string, unknown>>): Promise<ClaimLink[]> {
  const side = (id: number) => {
    const c = claims.get(id)!
    return `${describeSource({ ...c.source, number: id })}\n<claim of="${id}" conditions="${escapeMarkup(c.conditions ?? 'not stated')}">${escapeMarkup(c.text)}</claim>`
  }
  const batches = Array.from({ length: Math.ceil(links.length / PAIRS_PER_CHECK) }, (_, i) => links.slice(i * PAIRS_PER_CHECK, (i + 1) * PAIRS_PER_CHECK))
  const checked = await Promise.all(batches.map(async (batch) => {
    const pairs = batch.map((l, i) => `<pair id="${i + 1}">\n${side(l.from)}\n${side(l.to)}\n</pair>`).join('\n\n')
    const checks = await retryOnce(async () => readList(await ask(CHECK_SKILL, pairs), 'checks', checkShape))
    return batch.map((link, i) => ({ link, check: checks.find((c) => c.pair === i + 1) }))
  }))
  return checked.flat().flatMap(({ link: { from, to }, check }): ClaimLink[] => {
    if (!check?.same_change || !check.first.measured || !check.second.measured) return []
    return [{ from, to, kind: check.same_effect ? 'supports' : check.comparable ? 'contradicts' : 'conditions', why: check.why }]
  })
}

export async function reviewPapers({ topic, papers, openPaper, generate }: ReviewOptions): Promise<Review> {
  let cost = 0
  let dropped = 0
  const ask = async (name: string, system: string, user: string, think = false) => {
    const reply = await generate(name, system, user, { think })
    cost += reply.cost
    return parseReply(reply.text)
  }

  async function read(paper: TaskPaper): Promise<Omit<Claim, 'id'>[]> {
    const passages = await openPaper(paper.uid, topic)
    const text = passages.map((p, i) => describeSource({ ...p, number: i + 1 })).join('\n\n')
    const proposed = await retryOnce(async () => readList(await ask('read-for-review', READER_SKILL, `${text}\n\nTopic: ${topic}`), 'claims', claimShape))
    const claims = proposed.slice(0, MOST_CLAIMS).flatMap(({ claim, conditions, quote }) => {
      const source = findQuote(quote, passages)
      return source ? [{ paper, text: claim, conditions: conditions ?? null, quote, source }] : []
    })
    dropped += Math.min(proposed.length, MOST_CLAIMS) - claims.length
    return claims
  }

  const claimsOf = new Map<TaskPaper, Omit<Claim, 'id'>[]>()
  let problem: unknown
  for await (const outcome of inParallel(papers, READERS_AT_ONCE, read)) {
    if ('value' in outcome) claimsOf.set(outcome.item, outcome.value)
    else if (isTemporary(outcome.error)) problem = outcome.error
    else throw outcome.error
  }
  if (claimsOf.size === 0 && problem) throw problem

  const claims = papers.flatMap((p) => claimsOf.get(p) ?? []).map((c, i): Claim => ({ id: i + 1, ...c }))
  const known = new Map(claims.map((c) => [c.id, c]))
  const papersOf = (ids: number[]) => new Set(ids.map((id) => known.get(id)?.paper))
  const result = {
    claims, dropped,
    silent: papers.filter((p) => claimsOf.get(p)?.length === 0),
    failed: papers.filter((p) => !claimsOf.has(p)),
  }
  if (papersOf([...known.keys()]).size < 2) return { ...result, themes: [], links: [], unconfirmed: 0, cost }

  const list = claims.map((c) =>
    `<claim id="${c.id}" paper="${escapeMarkup(c.paper.title)}" conditions="${escapeMarkup(c.conditions ?? 'not stated')}">${escapeMarkup(c.text)}</claim>`).join('\n')
  const { themes, pairs } = await retryOnce(async () => {
    const reply = await ask('link-claims', LINK_SKILL, `${list}\n\nTopic: ${topic}`, true)
    return { themes: readList(reply, 'themes', themeShape), pairs: readList(reply, 'pairs', pairShape) }
  })
  const seen = new Set<string>()
  const proposed = pairs.filter(({ from, to }) => {
    const pair = [from, to].sort((a, b) => a - b).join('-')
    if (!known.has(from) || !known.has(to) || papersOf([from, to]).size < 2 || seen.has(pair)) return false
    seen.add(pair)
    return true
  }).slice(0, MOST_PAIRS)
  const confirmed = proposed.length === 0 ? [] : await checkLinks(proposed, known, (system, user) => ask('check-links', system, user))
  return {
    ...result,
    themes: themes.map((t) => ({ title: t.title, claims: [...new Set(t.claims)].filter((id) => known.has(id)) })).filter((t) => papersOf(t.claims).size > 1),
    links: confirmed,
    unconfirmed: proposed.length - confirmed.length,
    cost,
  }
}
