import { QdrantClient } from '@qdrant/js-client-rest'
import { env } from './env'

// Qdrant finds passages, and Postgres holds them. A point has only the vector and what a search filters on,
// so an answer never shows a passage that Postgres does not have.

export class VectorStoreError extends Error {
  override name = 'VectorStoreError'
}

const BATCH_SIZE = 256
const collection = env.qdrantCollection
// The version check sends a request on import. docker-compose.yml pins the server to the version of the client.
const client = new QdrantClient({ url: env.qdrantUrl, timeout: 30_000, checkCompatibility: false })

// Qdrant takes only numbers and UUIDs as ids. The same passage always gets the same one.
const NAMESPACE = '3d1c1a52-7c0e-4a57-9f0b-6a1f0f1f7b10'
const pointId = (chunkUid: string) => Bun.randomUUIDv5(chunkUid, NAMESPACE)

async function request<T>(work: Promise<T>): Promise<T> {
  try {
    return await work
  } catch (error) {
    throw new VectorStoreError(`Qdrant request failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
  }
}

const matchAny = (key: 'paper_uid' | 'library_uid', any: string[]) => ({ key, match: { any } })

export async function prepareVectors() {
  const { exists } = await request(client.collectionExists(collection))
  if (!exists) await request(client.createCollection(collection, { vectors: { size: env.embeddingDimension, distance: 'Cosine' } }))
  for (const field_name of ['paper_uid', 'library_uid']) {
    await request(client.createPayloadIndex(collection, { field_name, field_schema: 'keyword', wait: true }))
  }
}

export interface PassageVector {
  uid: string
  paperUid: string
  libraryUid: string
  vector: number[]
}

export async function saveVectors(passages: PassageVector[]) {
  for (let i = 0; i < passages.length; i += BATCH_SIZE) {
    const points = passages.slice(i, i + BATCH_SIZE).map(({ uid, paperUid, libraryUid, vector }) => ({
      id: pointId(uid),
      vector,
      payload: { chunk_uid: uid, paper_uid: paperUid, library_uid: libraryUid },
    }))
    await request(client.upsert(collection, { points, wait: true }))
  }
}

/** Also removes passages that an earlier, longer version of the paper had. */
export async function replacePaperVectors(paperUid: string, passages: PassageVector[]) {
  await saveVectors(passages)
  await request(client.delete(collection, {
    filter: { must: [matchAny('paper_uid', [paperUid])], must_not: [{ has_id: passages.map((p) => pointId(p.uid)) }] },
    wait: true,
  }))
}

export async function deletePaperVectors(paperUids: string[]) {
  await request(client.delete(collection, { filter: { must: [matchAny('paper_uid', paperUids)] }, wait: true }))
}

export const countVectors = async (paperUid: string) =>
  (await request(client.count(collection, { filter: { must: [matchAny('paper_uid', [paperUid])] }, exact: true }))).count

export async function findMissing(chunkUids: string[]): Promise<string[]> {
  const missing: string[] = []
  for (let i = 0; i < chunkUids.length; i += BATCH_SIZE) {
    const batch = chunkUids.slice(i, i + BATCH_SIZE)
    const points = await request(client.retrieve(collection, { ids: batch.map(pointId), with_payload: false, with_vector: false }))
    const found = new Set(points.map((p) => p.id))
    missing.push(...batch.filter((uid) => !found.has(pointId(uid))))
  }
  return missing
}

interface VectorFilter {
  libraryUid?: string | null
  paperUid?: string | null
  chunkUids?: string[]
}

/** The closest passages first, with their cosine similarity. */
export async function searchVectors(vector: number[], { libraryUid, paperUid, chunkUids }: VectorFilter, limit: number) {
  const must = [
    ...(libraryUid ? [matchAny('library_uid', [libraryUid])] : []),
    ...(paperUid ? [matchAny('paper_uid', [paperUid])] : []),
    ...(chunkUids ? [{ has_id: chunkUids.map(pointId) }] : []),
  ]
  const { points } = await request(client.query(collection, { query: vector, filter: { must }, limit, with_payload: ['chunk_uid', 'paper_uid'] }))
  return points.map((p) => ({ uid: String(p.payload?.chunk_uid), paperUid: String(p.payload?.paper_uid), score: p.score }))
}
