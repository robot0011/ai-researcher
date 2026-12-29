import { app } from './app'
import { releaseInterruptedPlans } from './chats'
import { prepareDatabase } from './db'
import { env } from './env'
import { readWaitingExperiments } from './experiments'
import { copyOldFiles, prepareFiles } from './files'
import { failInterruptedPapers, restoreVectors } from './papers'
import { moveOldReviews } from './reviews'
import { listPaperUids } from './search'
import { loadSettings } from './settings'
import { serveSite } from './site'
import { startTracing, tracingAccount } from './tracing'
import { prepareVectors } from './vectors'

const account = tracingAccount()
if (account) {
  const stopTracing = startTracing(account)
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => stopTracing().finally(() => process.exit()))
}
console.log(account ? `Tracing to ${account.baseUrl}` : 'Tracing is off: no Langfuse keys in .env')

await Promise.all([prepareDatabase(), prepareVectors(), prepareFiles()])
await loadSettings()
await failInterruptedPapers()
await releaseInterruptedPlans()
const moved = await moveOldReviews()
if (moved > 0) console.log(`Moved ${moved} reviews to the files of their projects`)
const copied = await copyOldFiles(await listPaperUids({}))
if (copied > 0) console.log(`Copied ${copied} PDF files from ${env.uploadDir} to S3`)
const restored = await restoreVectors()
if (restored > 0) console.log(`Copied ${restored} vectors from Postgres to Qdrant`)
if (env.siteDir) app.use(await serveSite(env.siteDir))
// Writing an answer can take longer than the 10 second default.
app.listen({ hostname: env.host, port: env.port, idleTimeout: 150 })
console.log(`API on http://${env.host}:${env.port}, docs on /openapi`)
// In the background: with many papers this takes minutes.
void readWaitingExperiments()
