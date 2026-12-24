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

export const generateText = async (name: string, system: string, user: string, options: GenerateOptions = {}): Promise<string> =>
  (await generate(name, system, user, options)).text

interface GenerateOptions {
  json?: boolean
  /** Lets the model reason a little before it writes JSON. Without a cap it once reasoned for two minutes and wrote nothing. */
  think?: boolean
  signal?: AbortSignal
}

/** With `json`, the prompt is raw paper text and the reply is taken from it, so the trace records only their size. */
export function generate(name: string, system: string, user: string, options: GenerateOptions = {}): Promise<{ text: string; cost: number }> {
  return startActiveObservation(name, async (generation) => {
    const userText = options.json ? `[${user.length} characters of paper text, not sent]` : user
    generation.update({
      model: env.chatModel,
      input: [{ role: 'system', content: system }, { role: 'user', content: userText }],
    })
    const { text, usage } = await requestText(system, user, options)
    const content = options.json ? `[${text.length} characters of findings, not sent]` : text
    generation.update({ output: { role: 'assistant', content }, ...usageDetails(usage) })
    return { text, cost: usage?.cost ?? 0 }
  }, { asType: 'generation' })
}

async function requestText(system: string, user: string, options: GenerateOptions) {
  const response = await fetch(`${env.openRouterUrl}/chat/completions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${env.openRouterKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: env.chatModel,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      // Filling in JSON needs no reasoning. Leaving it on took four times as long for the same number of findings.
      ...(options.json && { response_format: { type: 'json_object' }, reasoning: options.think ? { effort: 'low' } : { enabled: false } }),
    }),
    signal: AbortSignal.any([AbortSignal.timeout(120_000), ...(options.signal ? [options.signal] : [])]),
  })
  const body = (await response.json().catch(() => null)) as {
    choices?: { message?: { content?: string | null } }[]
    error?: { message?: string }
    usage?: Usage
  } | null
  if (!response.ok || body?.error) {
    throw new LLMError(`Language model request failed (${response.status}): ${body?.error?.message ?? 'no details'}`)
  }
  const text = body?.choices?.[0]?.message?.content?.trim()
  if (!text) throw new LLMError('The language model returned an empty response.')
  return { text, usage: body?.usage }
}

export function parseReply(text: string): Record<string, unknown> {
  try {
    const reply: unknown = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, ''))
    if (reply && typeof reply === 'object') return reply as Record<string, unknown>
  } catch {}
  throw new LLMError('The language model returned an unreadable reply.')
}
