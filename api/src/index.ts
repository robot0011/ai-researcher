import { app } from './app'
import { releaseInterruptedPlans } from './chats'
import { prepareDatabase } from './db'
import { env } from './env'
import { countOutdatedPapers, prepareGraph } from './graph'
import { mirrorMemory } from './memory'
import { failInterruptedPapers, restoreVectors } from './papers'
import { serveSite } from './site'
import { startTracing, tracingAccount } from './tracing'
import { prepareVectors } from './vectors'

const account = tracingAccount()
if (account) {
  const stopTracing = startTracing(account)
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => stopTracing().finally(() => process.exit()))
}
console.log(account ? `Tracing to ${account.baseUrl}` : 'Tracing is off: no Langfuse keys in .env')

await Promise.all([prepareDatabase(), prepareGraph(), prepareVectors()])
await failInterruptedPapers()
await releaseInterruptedPlans()
await mirrorMemory()
const restored = await restoreVectors()
if (restored > 0) console.log(`Copied ${restored} vectors from Postgres to Qdrant`)
const outdated = await countOutdatedPapers()
if (outdated > 0) console.warn(`The graph of ${outdated} papers is from an older version and is not searched. Run: bun run --cwd api reindex`)
if (env.siteDir) app.use(await serveSite(env.siteDir))
// Writing an answer can take longer than the 10 second default.
app.listen({ hostname: env.host, port: env.port, idleTimeout: 150 })
console.log(`API on http://${env.host}:${env.port}, docs on /openapi`)
