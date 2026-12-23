import { env } from './env'

const BATCH_SIZE = 64

export class EmbeddingError extends Error {
  override name = 'EmbeddingError'
}

async function embedBatch(input: string[]): Promise<number[][]> {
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
  return vectors
}

export async function embed(texts: string[]): Promise<number[][]> {
  const vectors: number[][] = []
  for (let i = 0; i < texts.length; i += BATCH_SIZE) {
    vectors.push(...(await embedBatch(texts.slice(i, i + BATCH_SIZE))))
  }
  return vectors
}
