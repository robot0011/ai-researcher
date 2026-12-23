import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import neo4j from 'neo4j-driver'
import postgres from 'postgres'

// Import this before anything from src. It points the API at a separate Postgres database
// and a separate Neo4j server (graph-test), and empties both each time.
const url = new URL(process.env.API_DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:5433/ai_researcher')
const admin = postgres(url.href, { max: 1, onnotice: () => {} })
await admin`drop database if exists ai_researcher_test with (force)`
await admin`create database ai_researcher_test`
await admin.end()

url.pathname = '/ai_researcher_test'
process.env.API_DATABASE_URL = url.href
process.env.API_UPLOAD_DIR = await mkdtemp(join(tmpdir(), 'papers-'))

const graphUrl = 'bolt://127.0.0.1:7688'
const graph = neo4j.driver(graphUrl, neo4j.auth.basic('neo4j', 'researcher'))
await graph.executeQuery('MATCH (n) DETACH DELETE n')
await graph.close()
process.env.API_NEO4J_URL = graphUrl
