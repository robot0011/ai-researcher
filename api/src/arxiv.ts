const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

const clean = (xml: string) =>
  xml.replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => ENTITIES[name] ?? '').replace(/\s+/g, ' ').trim()

export function parseArxiv(feed: string) {
  return [...feed.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map(([, entry = '']) => {
    const read = (tag: string) => clean(entry.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`))?.[1] ?? '')
    const id = read('id').split('/abs/')[1] ?? ''
    return { id, url: `https://arxiv.org/abs/${id}`, title: read('title'), summary: read('summary'), year: read('published').slice(0, 4) }
  }).filter((paper) => paper.id && paper.title)
}

// Only a few plain words leave this machine, whatever a passage may have talked the model into.
export function buildArxivQuery(query: string): string {
  return (query.match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, 8).map((word) => `all:${word}`).join(' AND ')
}

export async function searchArxiv(query: string, signal?: AbortSignal) {
  const params = new URLSearchParams({ search_query: buildArxivQuery(query), max_results: '5', sortBy: 'relevance' })
  const timeout = AbortSignal.timeout(15_000)
  const response = await fetch(`https://export.arxiv.org/api/query?${params}`, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
  if (!response.ok) throw new Error(`arXiv answered with status ${response.status}`)
  return parseArxiv(await response.text())
}
