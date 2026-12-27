import { z } from 'zod'
import { type AgentEvent, type FoundSource, describeSource, escapeMarkup } from './agent'
import { retryOnce } from './extract'
import { LLMError, parseReply } from './llm'
import { toLetters } from './ontology'
import { type TaskPaper, inParallel } from './paper-tasks'

// topic --> 3 to 5 questions --> one reader for each paper, twice --> code checks every quote --> one model links the claims --> another look at each link next to its passages
// The files in skills/literature-review say what to note and how to link. The order and the checks are code.

const skill = (name: string) => Bun.file(new URL(`skills/literature-review/${name}.md`, import.meta.url)).text()
const PLAN_SKILL = await skill('plan-questions')
const READER_SKILL = await skill('read-paper')
const LINK_SKILL = await skill('link-claims')
const CHECK_SKILL = await skill('check-links')

/** The frontend repeats these limits in `tasks.ts`. */
export const REVIEW_PAPERS = { min: 2, max: 20 }
const READERS_AT_ONCE = 5
const CLAIMS_PER_QUESTION = 2
// One reading had 71% of the claims that came back in four trials, and two together had 93%.
const READINGS = 2
const SHORTEST_QUOTE = 15
// The reply for 16 pairs at once was longer than the model may write.
const PAIRS_PER_CHECK = 4
const MOST_PAIRS = 20

export interface Claim {
  id: number
  paper: TaskPaper
  /** The number of the question it answers, from 1. */
  question: number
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
  questions: string[]
  papers: TaskPaper[]
  /** For the theme titles and the reasons of the links. Claims stay in English, like their quotes. */
  language?: string
  openPaper: (paperUid: string, topic: string) => Promise<FoundSource[]>
  generate: (name: string, system: string, user: string, options: { think: boolean }) => Promise<{ text: string; cost: number }>
  signal?: AbortSignal
}

export type ReviewStep = Exclude<AgentEvent, { type: 'answer' }>

const line = z.string().trim().min(1).max(600)
const questionsShape = z.array(line).min(3).max(5)
const claimShape = z.object({ claim: line, conditions: line.nullish(), quote: z.string().max(2000) })
const answerShape = z.object({ question: z.number().int(), claims: z.array(z.unknown()) })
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
export async function checkLinks(links: Pick<ClaimLink, 'from' | 'to'>[], claims: Map<number, Claim>, language: string, ask: (system: string, user: string) => Promise<Record<string, unknown>>): Promise<ClaimLink[]> {
  const side = (id: number) => {
    const c = claims.get(id)!
    return `${describeSource({ ...c.source, number: id })}\n<claim of="${id}" conditions="${escapeMarkup(c.conditions ?? 'not stated')}">${escapeMarkup(c.text)}</claim>`
  }
  const batches = Array.from({ length: Math.ceil(links.length / PAIRS_PER_CHECK) }, (_, i) => links.slice(i * PAIRS_PER_CHECK, (i + 1) * PAIRS_PER_CHECK))
  const checked = await Promise.all(batches.map(async (batch) => {
    const pairs = batch.map((l, i) => `<pair id="${i + 1}">\n${side(l.from)}\n${side(l.to)}\n</pair>`).join('\n\n')
    const checks = await retryOnce(async () => readList(await ask(CHECK_SKILL, `${pairs}\n\nWrite "why" in ${language}.`), 'checks', checkShape))
    return batch.map((link, i) => ({ link, check: checks.find((c) => c.pair === i + 1) }))
  }))
  return checked.flat().flatMap(({ link: { from, to }, check }): ClaimLink[] => {
    if (!check?.same_change || !check.first.measured || !check.second.measured) return []
    return [{ from, to, kind: check.same_effect ? 'supports' : check.comparable ? 'contradicts' : 'conditions', why: check.why }]
  })
}

/** Every reader gets the same questions. With only the topic, each noted something else at every run. */
export async function planQuestions(topic: string, generate: ReviewOptions['generate']): Promise<{ questions: string[]; cost: number }> {
  let cost = 0
  const questions = await retryOnce(async () => {
    const reply = await generate('plan-questions', PLAN_SKILL, `Topic: ${topic}`, { think: false })
    cost += reply.cost
    const parsed = questionsShape.safeParse(parseReply(reply.text).questions)
    if (!parsed.success) throw new LLMError('The language model returned an unreadable reply.')
    return parsed.data
  })
  return { questions, cost }
}

const isSame = (a: Omit<Claim, 'id'>, b: Omit<Claim, 'id'>) => {
  const [one, other] = [toLetters(a.quote), toLetters(b.quote)]
  return a.source.id === b.source.id && (one.includes(other) || other.includes(one))
}

/** For callers that only want the result. */
export async function withoutSteps<T>(run: AsyncGenerator<unknown, T>): Promise<T> {
  while (true) {
    const next = await run.next()
    if (next.done) return next.value
  }
}

export async function* reviewPapers({ topic, questions, papers, language = 'English', openPaper, generate, signal }: ReviewOptions): AsyncGenerator<ReviewStep, Review> {
  let cost = 0
  let dropped = 0
  const ask = async (name: string, system: string, user: string, think = false) => {
    const reply = await generate(name, system, user, { think })
    cost += reply.cost
    return parseReply(reply.text)
  }

  async function read(paper: TaskPaper): Promise<Omit<Claim, 'id'>[]> {
    const passages = await retryOnce(() => openPaper(paper.uid, topic))
    // Asked about nothing, the reader made up claims with quotes.
    if (passages.length === 0) throw new LLMError('No passages were found in this paper.')
    const claims: Omit<Claim, 'id'>[] = []
    for (let i = 0; i < READINGS; i++) {
      for (const claim of await readOnce(paper, passages)) if (!claims.some((c) => isSame(c, claim))) claims.push(claim)
    }
    return claims.sort((a, b) => a.question - b.question)
  }

  async function readOnce(paper: TaskPaper, passages: FoundSource[]): Promise<Omit<Claim, 'id'>[]> {
    const text = passages.map((p, i) => describeSource({ ...p, number: i + 1 })).join('\n\n')
    const list = questions.map((q, i) => `${i + 1}. ${q}`).join('\n')
    const answers = await retryOnce(async () => {
      const found = readList(await ask('read-for-review', READER_SKILL, `${text}\n\nTopic: ${topic}\nQuestions:\n${list}`), 'answers', answerShape)
      // Allowed to leave a question out, the reader often left out one that the paper answers.
      return questions.map((_, i) => {
        const answer = found.find((a) => a.question === i + 1)
        if (!answer) throw new LLMError('The reader did not answer every question.')
        return answer
      })
    })
    return answers.flatMap(({ question, claims: proposed }) => {
      const claims = proposed.flatMap((item) => {
        const { quote = '', claim = '', conditions } = claimShape.safeParse(item).data ?? {}
        const source = findQuote(quote, passages)
        return source ? [{ paper, question, text: claim, conditions: conditions ?? null, quote, source }] : []
      })
      dropped += proposed.length - claims.length
      return claims.slice(0, CLAIMS_PER_QUESTION)
    })
  }

  yield { type: 'calls', calls: papers.map((p) => ({ id: p.uid, tool: 'read_for_review', input: p.title })) }
  const claimsOf = new Map<TaskPaper, Omit<Claim, 'id'>[]>()
  let problem: unknown
  for await (const outcome of inParallel(papers, READERS_AT_ONCE, read)) {
    signal?.throwIfAborted()
    const { uid: id } = outcome.item
    if ('value' in outcome) {
      claimsOf.set(outcome.item, outcome.value)
      yield { type: 'results', results: [{ id, found: outcome.value.length, added: outcome.value.length }] }
    } else if (isTemporary(outcome.error)) {
      problem = outcome.error
      yield { type: 'results', results: [{ id, found: 0, added: 0, error: (outcome.error as Error).message }] }
    } else throw outcome.error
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

  yield { type: 'calls', calls: [{ id: 'link', tool: 'link_claims', input: `${claims.length} findings from ${papersOf([...known.keys()]).size} papers` }] }
  const list = claims.map((c) =>
    `<claim id="${c.id}" paper="${escapeMarkup(c.paper.title)}" conditions="${escapeMarkup(c.conditions ?? 'not stated')}">${escapeMarkup(c.text)}</claim>`).join('\n')
  const { themes, pairs } = await retryOnce(async () => {
    const reply = await ask('link-claims', LINK_SKILL, `${list}\n\nTopic: ${topic}\nWrite the theme titles in ${language}.`, true)
    return { themes: readList(reply, 'themes', themeShape), pairs: readList(reply, 'pairs', pairShape) }
  })
  const seen = new Set<string>()
  const proposed = pairs.filter(({ from, to }) => {
    const pair = [from, to].sort((a, b) => a - b).join('-')
    if (!known.has(from) || !known.has(to) || papersOf([from, to]).size < 2 || seen.has(pair)) return false
    seen.add(pair)
    return true
  }).slice(0, MOST_PAIRS)
  const confirmed = proposed.length === 0 ? [] : await checkLinks(proposed, known, language, (system, user) => ask('check-links', system, user))
  yield { type: 'results', results: [{ id: 'link', found: confirmed.length, added: confirmed.length }] }
  return {
    ...result,
    themes: themes.map((t) => ({ title: t.title, claims: [...new Set(t.claims)].filter((id) => known.has(id)) })).filter((t) => papersOf(t.claims).size > 1),
    links: confirmed,
    unconfirmed: proposed.length - confirmed.length,
    cost,
  }
}
