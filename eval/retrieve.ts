// Indexes the sample papers in a separate database and records what the API's own search returns.
import '../api/test-db/setup'
import { mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { loadQuestions, resultFile } from './questions'
import { indexSamplePapers } from './papers'
import type { Results } from './score'

const { DEFAULT_LIBRARY, closeDatabase, prepareDatabase } = await import('../api/src/db')
const { closeGraph } = await import('../api/src/graph')
const { findPassages } = await import('../api/src/search')
const { prepareVectors } = await import('../api/src/vectors')

const root = fileURLToPath(new URL('..', import.meta.url))
const questions = await loadQuestions()

await Promise.all([prepareDatabase(), prepareVectors()])
const arxivId = await indexSamplePapers({ graph: false }) // Retrieval scores do not depend on the graph.

const results: Results = {}
for (const question of questions) {
  const { matches } = await findPassages(question.question, { libraryUid: DEFAULT_LIBRARY }, 20)
  results[question.id] = matches.map((s) => ({ paper: arxivId.get(s.paperUid) ?? s.paperUid, page: s.page, text: s.text }))
}
await mkdir(`${root}/eval/results`, { recursive: true })
await Bun.write(resultFile('typescript.json'), JSON.stringify({ 'typescript with Qdrant': results }, null, 1))
await Promise.all([closeDatabase(), closeGraph()])
