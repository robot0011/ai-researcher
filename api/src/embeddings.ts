import { startActiveObservation } from '@langfuse/tracing'
import { env } from './env'
import { type Usage, usageDetails } from './llm'

const BATCH_SIZE = 64

export class EmbeddingError extends Error {
  override name = 'EmbeddingError'
}

async function embedBatch(input: string[]): Promise<{ vectors: number[][]; usage?: Usage }> {
  const response = await fetch(`${env.openRouterUrl}/embeddings`, {
    method: 'POST',
    headers: { authorization: `Bearer ${env.openRouterKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: env.embeddingModel,
      input,
      dimensions: env.embeddingDimension,
      encoding_format: 'float',
    }),
    signal: AbortSignal.timeout(60_000),
  })
  const body = (await response.json().catch(() => null)) as {
    data?: { index: number; embedding: number[] }[]
    error?: { message?: string }
    usage?: Usage
  } | null
  // OpenRouter can report a provider failure inside a 200 response.
  if (!response.ok || !body?.data) {
    throw new EmbeddingError(`Embedding request failed (${response.status}): ${body?.error?.message ?? 'no data returned'}`)
  }

  const vectors = body.data.toSorted((a, b) => a.index - b.index).map((d) => d.embedding)
  if (vectors.length !== input.length) {
    throw new EmbeddingError(`Expected ${input.length} embeddings, received ${vectors.length}`)
  }
  const wrong = vectors.find((v) => v.length !== env.embeddingDimension)
  if (wrong) throw new EmbeddingError(`Expected ${env.embeddingDimension} dimensions, received ${wrong.length}`)
  return { vectors, usage: body.usage }
}

export function embed(texts: string[]): Promise<number[][]> {
  return startActiveObservation('embed-texts', async (embedding) => {
    embedding.update({ model: env.embeddingModel, input: `${texts.length} texts` })
    const all: number[][] = []
    const total = { prompt_tokens: 0, cost: 0 }
    for (let i = 0; i < texts.length; i += BATCH_SIZE) {
      const { vectors, usage } = await embedBatch(texts.slice(i, i + BATCH_SIZE))
      all.push(...vectors)
      total.prompt_tokens += usage?.prompt_tokens ?? 0
      total.cost += usage?.cost ?? 0
    }
    embedding.update({ output: `${all.length} vectors`, ...usageDetails(total) })
    return all
  }, { asType: 'embedding' })
}
