import { startActiveObservation } from '@langfuse/tracing'
import { env } from './env'
import { type Usage, usageDetails } from './llm'

export class RerankError extends Error {
  override name = 'RerankError'
}

interface Passage {
  title: string
  section: string | null
  text: string
}

/** Reads the question and each passage together, which is slower than comparing vectors but judges better. */
export async function rerank<T extends Passage>(query: string, passages: T[], limit: number): Promise<T[]> {
  if (passages.length <= limit) return passages
  return startActiveObservation('rerank-passages', async (step) => {
    step.update({ model: env.rerankModel, input: `${passages.length} passages` })
    const { results, usage } = await requestScores(query, passages.map((p) => [p.title, p.section, p.text].filter(Boolean).join('\n')))
    const best = results.toSorted((a, b) => b.relevance_score - a.relevance_score).slice(0, limit)
    step.update({ output: `${best.length} passages`, ...usageDetails({ prompt_tokens: usage?.total_tokens, cost: usage?.cost }) })
    return best.map((r) => passages[r.index] as T)
  }, { asType: 'generation' })
}

async function requestScores(query: string, documents: string[]) {
  const response = await fetch(`${env.openRouterUrl}/rerank`, {
    method: 'POST',
    headers: { authorization: `Bearer ${env.openRouterKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: env.rerankModel, query, documents }),
    signal: AbortSignal.timeout(30_000),
  })
  const body = (await response.json().catch(() => null)) as {
    results?: { index: number; relevance_score: number }[]
    error?: { message?: string }
    usage?: Usage & { total_tokens?: number }
  } | null
  if (!response.ok || !body?.results) {
    throw new RerankError(`Rerank request failed (${response.status}): ${body?.error?.message ?? 'no results returned'}`)
  }
  const scored = new Set(body.results.map((r) => r.index))
  if (scored.size !== documents.length || documents.some((_, i) => !scored.has(i))) {
    throw new RerankError(`Expected ${documents.length} scored passages, received ${scored.size}`)
  }
  return { results: body.results, usage: body.usage }
}
