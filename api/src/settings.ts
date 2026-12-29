import { eq } from 'drizzle-orm'
import { db } from './db'
import { EmbeddingError, embed } from './embeddings'
import { env } from './env'
import { LLMError, generate } from './llm'
import { RerankError, rerank } from './rerank'
import { settings } from './schema'

// What the user set in the app goes before .env, without a restart.
// `general` does everything that needs OpenRouter. `chat` writes the answers, and follows `general` when nobody set it.

export type Provider = 'general' | 'chat'
interface Account {
  url: string
  key: string
  model: string
}

const HAS_CHAT_ENV = Boolean(process.env.CHAT_BASE_URL)
const FROM_ENV = { general: { url: env.openRouterUrl, model: env.openRouterModel }, chat: { url: env.chatUrl, model: env.chatModel } }

let saved: Partial<Record<Provider, Account>> = {}

export function applySettings(stored: Partial<Record<Provider, Account>>) {
  saved = stored
  const general = stored.general ?? FROM_ENV.general
  const chat = stored.chat ?? (HAS_CHAT_ENV ? FROM_ENV.chat : general)
  Object.assign(env, { openRouterUrl: general.url, openRouterModel: general.model, chatUrl: chat.url, chatModel: chat.model })
  env.savedKeys = { general: stored.general?.key, chat: stored.chat?.key }
}

export async function loadSettings() {
  const rows = await db.select().from(settings)
  applySettings(Object.fromEntries(rows.map(({ provider, url, key, model }) => [provider, { url, key, model }])))
}

/** The base address, or null if it cannot be one. People often paste the whole address of a call. */
export function cleanUrl(text: string): string | null {
  const url = URL.parse(text.trim())
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null
  return url.href.replace(/\/+$/, '').replace(/\/chat\/completions$/, '')
}

function currentKey(provider: Provider): string | null {
  try {
    return provider === 'chat' ? env.chatKey : env.openRouterKey
  } catch {
    return null
  }
}

/** The key itself never leaves the server. */
export function describeSettings() {
  const describe = (provider: Provider) => {
    const key = currentKey(provider)
    return {
      url: provider === 'chat' ? env.chatUrl : env.openRouterUrl,
      model: provider === 'chat' ? env.chatModel : env.openRouterModel,
      has_key: key !== null,
      key_end: key && key.length >= 12 ? key.slice(-4) : null,
      from: saved[provider] ? 'app' as const : provider === 'chat' && !HAS_CHAT_ENV ? 'general' as const : 'env' as const,
    }
  }
  return { general: describe('general'), chat: describe('chat'), embedding_model: env.embeddingModel, rerank_model: env.rerankModel }
}

/** Returns why it was not saved, or null. */
export async function saveSettings(provider: Provider, change: { url: string; model: string; key?: string }): Promise<string | null> {
  const url = cleanUrl(change.url)
  if (!url) return 'The address must start with http:// or https://, such as https://openrouter.ai/api/v1'
  const model = change.model.trim()
  if (!model) return 'Name the model'
  // A saved key only goes to the address it was given for.
  const isSameUrl = url === (provider === 'chat' ? env.chatUrl : env.openRouterUrl)
  const key = change.key?.trim() || (isSameUrl ? currentKey(provider) : null)
  if (!key) return isSameUrl ? 'Fill in the API key' : 'Fill in the API key for this address'
  const account = { url, key, model }
  await db.insert(settings).values({ provider, ...account }).onConflictDoUpdate({ target: settings.provider, set: account })
  await loadSettings()
  return null
}

export async function clearSettings(provider: Provider) {
  await db.delete(settings).where(eq(settings.provider, provider))
  await loadSettings()
}

/** Makes one small call of each kind that this provider is used for. Throws what went wrong. */
export async function checkSettings(provider: Provider) {
  const say = (openRouter: boolean) => generate('check-settings', 'Reply with the word OK.', 'Are you there?', { openRouter, timeout: 60_000, maxTokens: 200 })
  const passage = { title: 'Check', section: null }
  try {
    if (provider === 'chat') await say(false)
    else await Promise.all([say(true), embed(['check']), rerank('cats', [{ ...passage, text: 'Cats sleep.' }, { ...passage, text: 'Rockets fly.' }], 1)])
  } catch (error) {
    if (error instanceof LLMError || error instanceof EmbeddingError || error instanceof RerankError) throw error
    throw new LLMError(`No answer from ${provider === 'chat' ? env.chatUrl : env.openRouterUrl}: ${error instanceof Error ? error.message : error}`, { cause: error })
  }
}
