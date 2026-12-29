import { splitByUse } from './citations.ts'
import type { ChatMessage, Citation, Paper } from './types.ts'

const MEMORY_TOOLS = ['recall_facts', 'recall_memory']

/** Whether an answer gets the arXiv button. It stands out when the library did not help. */
export function literatureOffer(message: ChatMessage): 'suggested' | 'available' | null {
  if (message.role === 'user' || (message.kind && message.kind !== 'web') || !message.citations) return null
  // An answer about the user comes from the memory, and has no source to cite.
  const fromMemory = message.steps?.some((step) => MEMORY_TOOLS.includes(step.tool))
  return message.missing || (!fromMemory && splitByUse(message.content, message.citations).cited.length === 0) ? 'suggested' : 'available'
}

/** Whether the library was asked the question that these suggestions belong to. A request such as "find papers on X" was not. */
export function askedBefore(messages: ChatMessage[], index: number): boolean {
  const question = messages[index - 1]?.content
  return messages.slice(0, index - 1).some((m, i) => m.role === 'user' && m.content === question && messages[i + 1]?.kind !== 'literature')
}

export const arxivId = (suggestion: Citation) => suggestion.chunk_uid.replace(/^arxiv:/, '')

const toTitleKey = (title: string) => title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')

/** The library copy of a suggested paper. `added` holds the papers added on this page, whose title can be read differently from the PDF. */
export function findInLibrary(suggestion: Citation, papers: Paper[], added: Record<string, string>): Paper | undefined {
  const names = [`arXiv ${arxivId(suggestion)}`, (suggestion.title ?? '').replace(/ \(\d{4}\)$/, '')].map(toTitleKey)
  return papers.find((p) => p.paper_uid === added[suggestion.chunk_uid] || names.includes(toTitleKey(p.title)))
}
