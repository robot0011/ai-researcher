// Reads every indexed paper again from its stored PDF. Run it after changing chunking or the embedding model.
import { eq } from 'drizzle-orm'
import { closeDatabase, db, prepareDatabase } from './src/db'
import { prepareFiles, readFile } from './src/files'
import { embedFactsAgain } from './src/graph-memory'
import { reindexPaper } from './src/papers'
import { papers } from './src/schema'
import { loadSettings } from './src/settings'
import { prepareVectors } from './src/vectors'

await Promise.all([prepareDatabase(), prepareVectors(), prepareFiles()])
await loadSettings()
for (const paper of await db.select().from(papers).where(eq(papers.status, 'indexed'))) {
  try {
    const pdf = await readFile(paper.uid)
    if (!pdf) throw new Error('Its PDF file was not found. If it is still in the old folder, start the API once.')
    const result = await reindexPaper(paper, pdf)
    console.log(`${paper.title}: ${result.passages} passages`)
  } catch (error) {
    process.exitCode = 1
    console.error(`${paper.title}: not changed.`, error)
  }
}
console.log(`${await embedFactsAgain()} remembered facts embedded again`)
await closeDatabase()
