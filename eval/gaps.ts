// Looks for research gaps as the app does, to be checked by hand: bun eval/gaps.ts <file for the result> "request" "words of a title" ...
// It reads the library of the database in API_DATABASE_URL, and the answer takes some minutes.
import { answerWithGaps } from '../api/src/answer'
import { closeDatabase } from '../api/src/db'
import { closeGraph } from '../api/src/graph'
import { listPapers } from '../api/src/search'

const [out = 'gaps.md', request = 'Find research gaps in these papers', ...titles] = process.argv.slice(2)
const library = { libraryUid: 'lib_default' }
const papers = (await listPapers(library)).filter((p) => titles.some((t) => p.title.toLowerCase().includes(t.toLowerCase())))
if (papers.length !== titles.length) throw new Error(`${titles.length} titles were named, but ${papers.length} papers fit.`)

const started = Date.now()
const seconds = () => Math.round((Date.now() - started) / 1000)
const lines: string[] = []
try {
  for await (const event of answerWithGaps(request, papers, library)) {
    if (event.type === 'calls') lines.push(...event.calls.map((c) => `${seconds()} s: ${c.id} ${c.tool} ${c.input}`))
    else if (event.type === 'results') lines.push(...event.results.map((r) => `${seconds()} s: ${r.id} found ${r.found} ${r.error ?? ''}`))
    else lines.push(`\n${event.content}\n`, ...event.sources.map((s) => `[${s.number}] ${s.title.slice(0, 40)} p.${s.page}: ${s.text.replace(/\s+/g, ' ')}`))
  }
} catch (error) {
  lines.push(`ERROR ${error instanceof Error ? error.message : error}`)
}
await Bun.write(out, `# ${request}\n${seconds()} s\n\n${lines.join('\n')}\n`)
await Promise.all([closeDatabase(), closeGraph()])
