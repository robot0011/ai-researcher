import { fileURLToPath } from 'node:url'

export const env = {
  port: Number(process.env.API_PORT || 8001),
  databaseUrl: process.env.API_DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:5433/ai_researcher',
  neo4jUrl: process.env.API_NEO4J_URL || 'bolt://127.0.0.1:7687',
  neo4jUser: process.env.API_NEO4J_USER || 'neo4j',
  neo4jPassword: process.env.API_NEO4J_PASSWORD || 'researcher',
  uploadDir: process.env.API_UPLOAD_DIR || fileURLToPath(new URL('../data/uploads', import.meta.url)),
  openRouterUrl: process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1',
  chatModel: process.env.OPENROUTER_MODEL || 'deepseek/deepseek-v4.1-flash',
  embeddingModel: process.env.EMBEDDING_MODEL || 'qwen/qwen3-embedding-8b',
  embeddingDimension: 768,
  get openRouterKey() {
    const key = process.env.OPENROUTER_API_KEY
    if (!key) throw new Error('OPENROUTER_API_KEY is empty. Set it in .env.')
    return key
  },
}
