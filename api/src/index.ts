import { app } from './app'
import { prepareDatabase } from './db'
import { env } from './env'
import { prepareGraph } from './graph'
import { failInterruptedPapers } from './papers'
import { serveSite } from './site'
import { startTracing, tracingAccount } from './tracing'

const account = tracingAccount()
if (account) {
  const stopTracing = startTracing(account)
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => stopTracing().finally(() => process.exit()))
}
console.log(account ? `Tracing to ${account.baseUrl}` : 'Tracing is off: no Langfuse keys in .env')

await Promise.all([prepareDatabase(), prepareGraph()])
await failInterruptedPapers()
if (env.siteDir) app.use(await serveSite(env.siteDir))
// Writing an answer can take longer than the 10 second default.
app.listen({ hostname: env.host, port: env.port, idleTimeout: 150 })
console.log(`API on http://${env.host}:${env.port}, docs on /openapi`)
