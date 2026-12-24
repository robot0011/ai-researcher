const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

const PDF_TIMEOUT = 60_000
const ARXIV_ID = /^(?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})(?:v\d+)?$/

export class ArxivError extends Error {
  override name = 'ArxivError'
}

export type ArxivPaper = ReturnType<typeof parseArxiv>[number]

const clean = (xml: string) =>
  xml.replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => ENTITIES[name] ?? '').replace(/\s+/g, ' ').trim()

export function parseArxiv(feed: string) {
  return [...feed.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map(([, entry = '']) => {
    const read = (tag: string) => clean(entry.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`))?.[1] ?? '')
    const id = read('id').split('/abs/')[1] ?? ''
    return { id, url: `https://arxiv.org/abs/${id}`, title: read('title'), summary: read('summary'), year: read('published').slice(0, 4) }
  }).filter((paper) => paper.id && paper.title)
}

// arXiv ranks a match anywhere in a record like one in the title. Asking for both puts title matches higher.
// Only a few plain words leave this machine, whatever a passage may have talked the model into.
export function buildArxivQuery(query: string): string {
  const words = (query.match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, 8)
  return ['ti', 'all'].map((field) => `(${words.map((word) => `${field}:${word}`).join(' AND ')})`).join(' OR ')
}

export async function searchArxiv(query: string, { signal, max }: { signal?: AbortSignal; max: number }) {
  const params = new URLSearchParams({ search_query: buildArxivQuery(query), max_results: String(max), sortBy: 'relevance' })
  const timeout = AbortSignal.timeout(15_000)
  const response = await fetch(`https://export.arxiv.org/api/query?${params}`, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
  if (!response.ok) throw new Error(`arXiv answered with status ${response.status}`)
  return parseArxiv(await response.text())
}

export const isArxivId = (id: string) => ARXIV_ID.test(id) && !id.includes('\n')

export const isPdf = (bytes: Uint8Array) => new TextDecoder('latin1').decode(bytes.subarray(0, 1024)).includes('%PDF-')

/** The address is built here from a checked id, so no paper, model or request can point the download somewhere else. */
export async function downloadArxivPdf(id: string, maxBytes: number): Promise<Uint8Array<ArrayBuffer>> {
  if (!isArxivId(id)) throw new ArxivError('This is not an arXiv id.')
  try {
    const response = await fetch(`https://arxiv.org/pdf/${id}`, { redirect: 'error', signal: AbortSignal.timeout(PDF_TIMEOUT) })
    if (!response.ok || !response.body) throw new ArxivError(`arXiv answered with status ${response.status}.`)
    const parts: Uint8Array[] = []
    let size = 0
    const reader = response.body.getReader()
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      size += next.value.length
      if (size > maxBytes) {
        await reader.cancel()
        throw new ArxivError('This PDF is too large.')
      }
      parts.push(next.value)
    }
    const pdf = new Uint8Array(size)
    let offset = 0
    for (const part of parts) {
      pdf.set(part, offset)
      offset += part.length
    }
    if (!isPdf(pdf)) throw new ArxivError('arXiv did not send a PDF.')
    return pdf
  } catch (error) {
    if (error instanceof ArxivError) throw error
    throw new ArxivError(`The PDF could not be downloaded from arXiv: ${error instanceof Error ? error.message : error}`)
  }
}
