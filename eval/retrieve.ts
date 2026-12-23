// Indexes the sample papers in a separate database and records what the API's own search returns.
import '../api/test-db/setup'
import { mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { Glob } from 'bun'
import type { Question, Results } from './score'

const { DEFAULT_LIBRARY, closeDatabase, db, prepareDatabase } = await import('../api/src/db')
const { embed } = await import('../api/src/embeddings')
const { closeGraph } = await import('../api/src/graph')
const { indexPaper, savePaper } = await import('../api/src/papers')
const { searchChunks } = await import('../api/src/search')
const { libraries, papers } = await import('../api/src/schema')

const root = fileURLToPath(new URL('..', import.meta.url))
const questions: Question[] = await Bun.file(`${root}/eval/dataset.json`).json()

await prepareDatabase()
const [library] = await db.select().from(libraries)
if (!library) throw new Error('The default library is missing.')

const arxivId = new Map<string, string>()
const [vectors] = await Promise.all([
  embed(questions.map((q) => q.question)),
  ...[...new Glob('*.pdf').scanSync(`${root}/sample_papers`)].map(async (file) => {
    const pdf = await Bun.file(`${root}/sample_papers/${file}`).bytes()
    const paper = await savePaper(library.id, file, pdf)
    arxivId.set(paper.uid, file.split('_')[0] ?? file)
    await indexPaper(paper, pdf, { graph: false }) // Retrieval scores do not depend on the graph.
  }),
])
for (const paper of await db.select().from(papers)) {
  if (paper.status !== 'indexed') throw new Error(`${paper.title}: ${paper.errorMessage}`)
  console.log(`indexed "${paper.title}", ${paper.totalPages} pages, abstract ${paper.abstract.length} characters`)
}

const results: Results = {}
for (const [i, question] of questions.entries()) {
  const found = await searchChunks(vectors[i] as number[], { libraryUid: DEFAULT_LIBRARY })
  results[question.id] = found.map((s) => ({ paper: arxivId.get(s.paperUid) ?? s.paperUid, page: s.page, text: s.text }))
}
await mkdir(`${root}/eval/results`, { recursive: true })
await Bun.write(`${root}/eval/results/typescript.json`, JSON.stringify({ 'typescript with pgvector': results }, null, 1))
await Promise.all([closeDatabase(), closeGraph()])
