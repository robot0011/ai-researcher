import { type ArxivPaper, findTitles } from './arxiv'
import type { Citation } from './citations'

const escape = (text: string) => text.replace(/[\\{}]/g, '').replace(/[&%$#_]/g, '\\$&')
const plain = (text: string) => text.normalize('NFD').replace(/[^A-Za-z0-9]/g, '').toLowerCase()

/** One entry for each paper. The app keeps only titles, so authors and year come from arXiv. */
export function toBibtex(titles: string[], found: Map<string, ArxivPaper>): string {
  const used = new Set<string>()
  return titles.map((title) => {
    const paper = found.get(title)
    const word = title.split(/\s+/).map(plain).find((w) => w.length > 3) ?? 'paper'
    const base = paper ? `${plain(paper.authors[0]?.split(' ').at(-1) ?? '')}${paper.year}${word}` : word
    let key = base
    for (let i = 2; used.has(key); i++) key = `${base}${i}`
    used.add(key)
    const fields = paper
      ? { title: `{${escape(paper.title)}}`, author: paper.authors.map(escape).join(' and '), year: paper.year, eprint: paper.id.replace(/v\d+$/, ''), archivePrefix: 'arXiv', url: paper.url }
      : { title: `{${escape(title)}}`, note: 'Authors and year were not found on arXiv. Add them by hand' }
    return `@misc{${key},\n${Object.entries(fields).map(([name, value]) => `  ${name} = {${value}}`).join(',\n')}\n}`
  }).join('\n\n') + '\n'
}

export async function bibtexOf(sources: Citation[]): Promise<string> {
  const titles = [...new Set(sources.filter((s) => s.paper_uid).map((s) => s.title))]
  return toBibtex(titles, await findTitles(titles))
}
