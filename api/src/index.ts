import { app } from './app'
import { prepareDatabase } from './db'
import { env } from './env'
import { prepareGraph } from './graph'
import { failInterruptedPapers } from './papers'

await Promise.all([prepareDatabase(), prepareGraph()])
await failInterruptedPapers()
// Writing an answer can take longer than the 10 second default.
app.listen({ hostname: '127.0.0.1', port: env.port, idleTimeout: 150 })
console.log(`API on http://127.0.0.1:${env.port}, docs on /openapi`)
