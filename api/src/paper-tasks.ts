import { z } from 'zod'
import { LLMError, parseReply } from './llm'
import { toLetters } from './ontology'

// What Compare (compare.ts), Gaps (gaps.ts) and the reviews share.

export interface TaskPaper {
  uid: string
  title: string
}

/** The frontend repeats these limits in `tasks.ts`. */
export const TASKS = {
  compare: { papers: { min: 2, max: 5 } },
  gaps: { papers: { min: 1, max: 20 } },
}

export type PaperTask = keyof typeof TASKS

export type Generate = (name: string, system: string, user: string, options: { think: boolean }) => Promise<{ text: string; cost: number }>

/** Goes into prompts, so it cannot hold a sentence. */
export const languageName = z.string().trim().regex(/^[\p{L} ()-]{2,40}$/u)

/** The model shortens long quotes with dots. */
export const holdsQuote = (quote: string, text: string) => {
  const parts = quote.split(/\.{3}|…/).map(toLetters).filter(Boolean)
  return parts.join('').length >= 12 && parts.every((part) => toLetters(text).includes(part))
}

export const cellText = (text: string) => text.replace(/\s+/g, ' ').replaceAll('|', '\\|').trim()

/** The first row holds the headings. */
export const toTable = ([head = [], ...rows]: string[][]) => [head, head.map(() => '---'), ...rows].map((cells) => `| ${cells.join(' | ')} |`).join('\n')

/** Runs a few at a time and yields each result as soon as it is there. */
export async function* inParallel<T, R>(items: T[], limit: number, run: (item: T) => Promise<R>) {
  type Outcome = { item: T; value: R } | { item: T; error: unknown }
  const running = new Map<T, Promise<Outcome>>()
  const waiting = [...items]
  while (waiting.length > 0 || running.size > 0) {
    while (waiting.length > 0 && running.size < limit) {
      const item = waiting.shift() as T
      running.set(item, run(item).then((value) => ({ item, value }), (error: unknown) => ({ item, error })))
    }
    const outcome = await Promise.race(running.values())
    running.delete(outcome.item)
    yield outcome
  }
}

/** Asks for JSON and adds up the cost. */
export function askWith(generate: Generate) {
  let cost = 0
  const ask = async (name: string, system: string, user: string, think = false) => {
    const send = () => generate(name, system, user, { think })
    // An empty reply is often gone the second time. After a timeout, which has a cause, the user has waited long enough.
    const reply = await send().catch((error: unknown) => {
      if (error instanceof LLMError && !error.cause) return send()
      throw error
    })
    cost += reply.cost
    return parseReply(reply.text)
  }
  return { ask, spent: () => cost }
}
