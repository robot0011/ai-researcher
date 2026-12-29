import type { NumberedSource } from './agent'

/** A source as it is shown and stored. */
export interface Citation {
  number: number
  chunk_uid: string
  paper_uid?: string
  title: string
  text: string
  page_number?: number
  section?: string | null
  score?: number
  via?: string[]
  url?: string
  reason?: string
}

export const citationJson = (source: NumberedSource & { reason?: string }): Citation => ({
  number: source.number,
  chunk_uid: source.id,
  paper_uid: source.paperUid,
  title: source.title,
  text: source.text,
  page_number: source.page,
  section: source.section,
  score: source.score,
  via: source.via,
  url: source.url,
  reason: source.reason,
})
