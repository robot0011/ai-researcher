import type { Citation } from './types.ts'

/** Finds [2] and [1, 3]. */
export const CITATION = /(\[\d+(?:\s*,\s*\d+)*\])/g

export function splitByUse(content: string, sources: Citation[]) {
  const numbers = new Set((content.match(CITATION) ?? []).flatMap((mark) => (mark.match(/\d+/g) ?? []).map(Number)))
  return {
    cited: sources.filter((s) => numbers.has(s.number)),
    unused: sources.filter((s) => !numbers.has(s.number)),
  }
}

/** "3 Methods › 3.1 Workflow" becomes "3.1 Workflow". */
export const sectionName = (source: Citation) => source.section?.split(' › ').at(-1)

function siteOf(url: string): string {
  const host = new URL(url).hostname.replace(/^www\./, '')
  return host === 'arxiv.org' ? 'arXiv' : host
}

export const pageOf = (source: Citation) => (source.url ? siteOf(source.url) : `p. ${source.page_number}`)

export const placeOf = (source: Citation) => [sectionName(source), pageOf(source)].filter(Boolean).join(' · ')
