// Reads every indexed paper again from its stored PDF. Run it after changing chunking or the embedding model.
import { eq } from 'drizzle-orm'
import { closeDatabase, db, prepareDatabase } from './src/db'
import { closeGraph, prepareGraph } from './src/graph'
import { paperFile, reindexPaper } from './src/papers'
import { papers } from './src/schema'
import { prepareVectors } from './src/vectors'

await Promise.all([prepareDatabase(), prepareGraph(), prepareVectors()])
for (const paper of await db.select().from(papers).where(eq(papers.status, 'indexed'))) {
  try {
    const result = await reindexPaper(paper, await paperFile(paper.uid).bytes())
    console.log(`${paper.title}: ${result.passages} passages, ${result.entities} entities`)
  } catch (error) {
    process.exitCode = 1
    console.error(`${paper.title}: not changed.`, error)
  }
}
await Promise.all([closeDatabase(), closeGraph()])
