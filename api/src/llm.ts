import { env } from './env'

export class LLMError extends Error {
  override name = 'LLMError'
}

export async function generateText(system: string, user: string, options: { json?: boolean } = {}): Promise<string> {
  const response = await fetch(`${env.openRouterUrl}/chat/completions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${env.openRouterKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: env.chatModel,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      // Filling in JSON needs no reasoning. Leaving it on took four times as long for the same number of findings.
      ...(options.json && { response_format: { type: 'json_object' }, reasoning: { enabled: false } }),
    }),
    signal: AbortSignal.timeout(120_000),
  })
  const body = (await response.json().catch(() => null)) as {
    choices?: { message?: { content?: string | null } }[]
    error?: { message?: string }
  } | null
  if (!response.ok || body?.error) {
    throw new LLMError(`Language model request failed (${response.status}): ${body?.error?.message ?? 'no details'}`)
  }
  const text = body?.choices?.[0]?.message?.content?.trim()
  if (!text) throw new LLMError('The language model returned an empty response.')
  return text
}
