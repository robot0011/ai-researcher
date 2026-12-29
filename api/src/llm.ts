import { startActiveObservation } from '@langfuse/tracing'
import { env } from './env'

export class LLMError extends Error {
  override name = 'LLMError'
}

export interface Usage {
  prompt_tokens?: number
  completion_tokens?: number
  cost?: number
}

export const usageDetails = (usage: Usage | undefined) => ({
  usageDetails: { input: usage?.prompt_tokens ?? 0, output: usage?.completion_tokens ?? 0 },
  // OpenRouter reports the real price. Without it Langfuse would guess from its own table.
  ...(usage?.cost !== undefined && { costDetails: { total: usage.cost } }),
})

/** Coding Portal reports a failure as `{ message, errors }`. This turns it into the OpenAI format, which LangChain reads too. */
export async function chatFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const response = await fetch(input, init)
  if (response.ok) return response
  const body = (await response.clone().json().catch(() => null)) as { error?: unknown; message?: string; errors?: unknown } | null
  if (!body || body.error) return response
  const details = Array.isArray(body.errors) && body.errors.length ? body.errors.join('; ') : body.message
  return details ? Response.json({ error: { message: details } }, { status: response.status }) : response
}

export const generateText = async (name: string, system: string, user: string, options: GenerateOptions = {}): Promise<string> =>
  (await generate(name, system, user, options)).text

export interface WebPage {
  url: string
  title: string
  text: string
}

// One search costs $0.007, about ten times as much as an answer.
const WEB_SEARCH = {
  tools: [{ type: 'openrouter:web_search', parameters: { engine: 'exa', max_results: 5, max_total_results: 5, max_characters: 1500 } }],
  max_tool_calls: 1,
}

interface GenerateOptions {
  /** Milliseconds to wait for the whole reply. */
  timeout?: number
  /** Lets the model search the web once. OpenRouter runs the search and returns the pages. */
  web?: boolean
  /** Stays with OpenRouter when another provider writes the answers. A web search always does. */
  openRouter?: boolean
  json?: boolean
  /** Keeps the user text out of the trace, for a prompt that holds what was found in the papers. */
  hidden?: boolean
  /** Lets the model reason a little before it writes JSON. Without a cap it once reasoned for two minutes and wrote nothing. */
  think?: boolean
  /** OpenRouter holds back credit for the longest reply it may get, so many short calls at once need a limit. */
  maxTokens?: number
  signal?: AbortSignal
}

/** With `json`, the prompt is raw paper text and the reply is taken from it, so the trace records only their size. */
export function generate(name: string, system: string, user: string, options: GenerateOptions = {}): Promise<{ text: string; pages: WebPage[]; cost: number }> {
  return startActiveObservation(name, async (generation) => {
    const userText = options.json || options.hidden ? `[${user.length} characters of paper text, not sent]` : user
    generation.update({
      model: usesOpenRouter(options) ? env.openRouterModel : env.chatModel,
      input: [{ role: 'system', content: system }, { role: 'user', content: userText }],
    })
    const { text, pages, usage } = await requestText(system, user, options)
    const content = options.json ? `[${text.length} characters of findings, not sent]` : text
    generation.update({ output: { role: 'assistant', content }, ...usageDetails(usage) })
    return { text, pages, cost: usage?.cost ?? 0 }
  }, { asType: 'generation' })
}

const usesOpenRouter = (options: GenerateOptions) => options.web || options.openRouter

async function requestText(system: string, user: string, options: GenerateOptions) {
  const { url, key, model } = usesOpenRouter(options)
    ? { url: env.openRouterUrl, key: env.openRouterKey, model: env.openRouterModel }
    : { url: env.chatUrl, key: env.chatKey, model: env.chatModel }
  // Another provider may reason although it is told not to. That takes longer, and counts towards max_tokens.
  const atOpenRouter = url === env.openRouterUrl
  const response = await chatFetch(`${url}/chat/completions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      // Filling in JSON needs no reasoning. Leaving it on took four times as long for the same number of findings.
      ...(options.json && { response_format: { type: 'json_object' }, reasoning: options.think ? { effort: 'low' } : { enabled: false } }),
      ...(options.web && WEB_SEARCH),
      ...(atOpenRouter && options.maxTokens && { max_tokens: options.maxTokens }),
    }),
    signal: AbortSignal.any([AbortSignal.timeout(options.timeout ?? (atOpenRouter ? 120_000 : 300_000)), ...(options.signal ? [options.signal] : [])]),
  }).catch((error: unknown) => {
    if (error instanceof Error && error.name === 'TimeoutError') throw new LLMError('The language model did not answer in time.', { cause: error })
    throw error
  })
  const body = (await response.json().catch(() => null)) as {
    choices?: { message?: { content?: string | null; annotations?: { url_citation?: { url?: string; title?: string; content?: string } }[] } }[]
    error?: { message?: string }
    usage?: Usage
  } | null
  if (!response.ok || body?.error) {
    throw new LLMError(`Language model request failed (${response.status}): ${body?.error?.message ?? 'no details'}`)
  }
  const message = body?.choices?.[0]?.message
  const text = message?.content?.trim()
  if (!text) throw new LLMError('The language model returned an empty response.')
  const found = (message?.annotations ?? []).flatMap(({ url_citation: page }) => page?.url ? [[page.url, { url: page.url, title: page.title || page.url, text: page.content ?? '' }] as const] : [])
  return { text, pages: [...new Map(found).values()], usage: body?.usage }
}

export function parseReply(text: string): Record<string, unknown> {
  try {
    const reply: unknown = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, ''))
    if (reply && typeof reply === 'object') return reply as Record<string, unknown>
  } catch {}
  throw new LLMError('The language model returned an unreadable reply.')
}
