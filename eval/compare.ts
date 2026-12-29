// Compares things as the app does, to be checked by hand: bun eval/compare.ts <folder for results> "question" ...
// It reads the library of the database in DATABASE_URL, and the answers take one to three minutes each.
import { mkdir } from 'node:fs/promises'
import { answerWithComparison } from '../api/src/answer'
import { closeDatabase } from '../api/src/db'
import { closeGraph } from '../api/src/graph'

const [out = '.', ...questions] = process.argv.slice(2)
await mkdir(out, { recursive: true })

for (const [i, question] of questions.entries()) {
  const started = Date.now()
  const seconds = () => Math.round((Date.now() - started) / 1000)
  const lines: string[] = []
  try {
    for await (const event of answerWithComparison(question, { libraryUid: 'lib_default' })) {
      if (event.type === 'calls') lines.push(...event.calls.map((c) => `${seconds()} s: ${c.id} ${c.tool} ${c.input}`))
      else if (event.type === 'results') lines.push(...event.results.map((r) => `${seconds()} s: ${r.id} found ${r.found} ${r.error ?? ''}`))
      else if (event.type === 'needs_papers') lines.push('NEEDS PAPERS')
      else lines.push(`\n${event.content}\n`, ...event.sources.map((s) => `[${s.number}] ${s.title.slice(0, 40)} p.${s.page}`))
    }
  } catch (error) {
    lines.push(`ERROR ${error instanceof Error ? error.message : error}`)
  }
  await Bun.write(`${out}/${i + 1}.md`, `# ${question}\n${seconds()} s\n\n${lines.join('\n')}\n`)
}
await Promise.all([closeDatabase(), closeGraph()])
