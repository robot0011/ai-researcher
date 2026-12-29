import { fileURLToPath } from 'node:url'

// A typo must not switch a limit off: comparing with NaN is always false.
export function positiveNumber(name: string, fallback: number): number {
  const value = Number(process.env[name] || fallback)
  if (!(value > 0 && Number.isFinite(value))) throw new Error(`${name} must be a number above 0.`)
  return value
}

function requiredKey(name: string): string {
  const key = process.env[name]
  if (!key) throw new Error(`${name} is empty. Fill in the API key in Settings, or set it in .env.`)
  return key
}

const openRouterUrl = process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1'
const openRouterModel = process.env.OPENROUTER_MODEL || 'deepseek/deepseek-v4.1-flash'

export const env = {
  host: process.env.API_HOST || '127.0.0.1',
  /** Folder of the built frontend. Empty in development, where Vite serves it. */
  siteDir: process.env.API_SITE_DIR || '',
  port: Number(process.env.API_PORT || 8001),
  databaseUrl: process.env.API_DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:5433/ai_researcher',
  qdrantUrl: process.env.API_QDRANT_URL || 'http://127.0.0.1:6333',
  qdrantCollection: process.env.API_QDRANT_COLLECTION || 'passages',
  /** Off: papers are indexed and questions answered without the knowledge graph. Neo4j still holds the notes. */
  useGraph: process.env.USE_GRAPH === 'on',
  neo4jUrl: process.env.API_NEO4J_URL || 'bolt://127.0.0.1:7687',
  neo4jUser: process.env.API_NEO4J_USER || 'neo4j',
  neo4jPassword: process.env.API_NEO4J_PASSWORD || 'researcher',
  s3: {
    endpoint: process.env.API_S3_ENDPOINT || 'http://127.0.0.1:9000',
    region: process.env.API_S3_REGION || 'us-east-1',
    bucket: process.env.API_S3_BUCKET || 'papers',
    accessKeyId: process.env.API_S3_ACCESS_KEY_ID || 'researcher',
    secretAccessKey: process.env.API_S3_SECRET_ACCESS_KEY || 'researcher-secret',
  },
  /** Where the PDF files were before S3. */
  uploadDir: process.env.API_UPLOAD_DIR || fileURLToPath(new URL('../data/uploads', import.meta.url)),
  openRouterUrl,
  openRouterModel,
  /** Another OpenAI-compatible provider can answer. Embeddings, the reranker and web searches stay with OpenRouter. */
  chatUrl: process.env.CHAT_BASE_URL || openRouterUrl,
  chatModel: (process.env.CHAT_BASE_URL && process.env.CHAT_MODEL) || openRouterModel,
  /** Searches the web without OpenRouter. Empty: OpenRouter does it. */
  exaKey: process.env.EXA_API_KEY || '',
  embeddingModel: process.env.EMBEDDING_MODEL || 'qwen/qwen3-embedding-8b',
  embeddingDimension: 768,
  rerankModel: process.env.RERANK_MODEL || 'cohere/rerank-5-fast',
  agentMaxRounds: positiveNumber('AGENT_MAX_ROUNDS', 5),
  agentMaxCostUsd: positiveNumber('AGENT_MAX_COST_USD', 0.01),
  planMaxCostUsd: positiveNumber('PLAN_MAX_COST_USD', 0.05),
  /** Set in the app, see `settings.ts`. */
  savedKeys: {} as { general?: string | undefined; chat?: string | undefined },
  get openRouterKey(): string {
    return this.savedKeys.general ?? requiredKey('OPENROUTER_API_KEY')
  },
  get chatKey(): string {
    return this.savedKeys.chat ?? (this.chatUrl === this.openRouterUrl ? this.openRouterKey : requiredKey('CHAT_API_KEY'))
  },
}
