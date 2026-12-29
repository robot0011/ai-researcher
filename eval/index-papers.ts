// Indexes the sample papers once, so later measurements do not pay for them. Calls OpenRouter.
//   bun eval/index-papers.ts [start of a file name]   only that paper, to see what one costs
import '../api/test-db/setup'
import { indexSamplePapers } from './papers'

const { closeDatabase, prepareDatabase } = await import('../api/src/db')
const { prepareVectors } = await import('../api/src/vectors')
await Promise.all([prepareDatabase(), prepareVectors()])
await indexSamplePapers({ only: process.argv[2] })
await closeDatabase()
