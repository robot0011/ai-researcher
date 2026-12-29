import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import neo4j from 'neo4j-driver'
import postgres from 'postgres'

// Import this before anything from src. It points the API at a separate Postgres database, a separate
// Qdrant collection, a separate S3 bucket and a separate Neo4j server (graph-test), and empties all of them each time.
// TEST_SLOT=b uses other names, so two runs can go at once. TEST_GRAPH_URL must then name a second Neo4j server.
const slot = process.env.TEST_SLOT ? `_${process.env.TEST_SLOT}` : ''
if (!/^\w*$/.test(slot)) throw new Error('TEST_SLOT may only hold letters, digits and underscores.')
if (slot && !process.env.TEST_GRAPH_URL) throw new Error('TEST_SLOT needs TEST_GRAPH_URL, or both runs would empty the same graph.')
const database = `ai_researcher_test${slot}`
const collection = `passages_test${slot}`
const url = new URL(process.env.API_DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:5433/ai_researcher')
const admin = postgres(url.href, { max: 1, onnotice: () => {} })
await admin`drop database if exists ${admin(database)} with (force)`
await admin`create database ${admin(database)}`
await admin.end()

url.pathname = `/${database}`
process.env.API_DATABASE_URL = url.href
process.env.API_UPLOAD_DIR = await mkdtemp(join(tmpdir(), 'papers-'))

const vectorsUrl = process.env.API_QDRANT_URL || 'http://127.0.0.1:6333'
process.env.API_QDRANT_COLLECTION = collection
const dropped = await fetch(`${vectorsUrl}/collections/${collection}`, { method: 'DELETE' })
if (!dropped.ok) throw new Error(`Qdrant could not delete the test collection (${dropped.status}).`)

const graphUrl = process.env.TEST_GRAPH_URL || 'bolt://127.0.0.1:7688'
const graph = neo4j.driver(graphUrl, neo4j.auth.basic('neo4j', 'researcher'))
await graph.executeQuery('MATCH (n) DETACH DELETE n')
await graph.close()
process.env.API_NEO4J_URL = graphUrl
process.env.USE_GRAPH = 'on'
process.env.EXA_API_KEY = ''

// Bucket names cannot hold capitals or underscores.
process.env.API_S3_BUCKET = `papers-test${slot.replace('_', '-').toLowerCase()}`
// The settings are read once, at this import. Everything above has to be set before it, or the tests write into the user's own data.
const { env } = await import('../src/env')
if (env.databaseUrl !== url.href || env.qdrantCollection !== collection || env.neo4jUrl !== graphUrl || env.s3.bucket !== process.env.API_S3_BUCKET) {
  throw new Error('The API settings were read before the test settings. Stopped, so that the tests do not change real data.')
}
const { prepareFiles } = await import('../src/files')
await prepareFiles()
const files = new Bun.S3Client(env.s3)
for (let page = await files.list(); page.contents?.length; page = await files.list()) {
  await Promise.all(page.contents.map((file) => files.delete(file.key)))
}
