import { splitByUse } from './citations.ts'
import type { ChatMessage, Citation, Paper } from './types.ts'

/** Whether an answer gets the arXiv button. It stands out when the library did not help. */
export function literatureOffer(message: ChatMessage): 'suggested' | 'available' | null {
  if (message.role === 'user' || message.kind === 'literature' || !message.citations) return null
  return message.missing || splitByUse(message.content, message.citations).cited.length === 0 ? 'suggested' : 'available'
}

export const arxivId = (suggestion: Citation) => suggestion.chunk_uid.replace(/^arxiv:/, '')

const toTitleKey = (title: string) => title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')

/** The library copy of a suggested paper. `added` holds the papers added on this page, whose title can be read differently from the PDF. */
export function findInLibrary(suggestion: Citation, papers: Paper[], added: Record<string, string>): Paper | undefined {
  const names = [`arXiv ${arxivId(suggestion)}`, (suggestion.title ?? '').replace(/ \(\d{4}\)$/, '')].map(toTitleKey)
  return papers.find((p) => p.paper_uid === added[suggestion.chunk_uid] || names.includes(toTitleKey(p.title)))
}
