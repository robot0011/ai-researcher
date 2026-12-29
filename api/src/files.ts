import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { env } from './env'

// The PDF files are in S3. RustFS in docker-compose.yml is the local one, and any other S3 service works by its settings.

export class FileStoreError extends Error {
  override name = 'FileStoreError'
}

const bucket = new Bun.S3Client(env.s3)
const keyOf = (paperUid: string) => `${paperUid}.pdf`
const oldPath = (paperUid: string) => join(env.uploadDir, keyOf(paperUid))
const codeOf = (error: unknown) => (error as { code?: string } | null)?.code

async function request<T>(work: Promise<T>): Promise<T> {
  try {
    return await work
  } catch (error) {
    throw new FileStoreError(`S3 request failed (${codeOf(error) ?? 'no code'}): ${error instanceof Error ? error.message : String(error)}`, { cause: error })
  }
}

/** Makes the bucket if there is none. Keys for a cloud service often may not do that, so an existing bucket is left alone. */
export async function prepareFiles() {
  try {
    await bucket.list({ maxKeys: 1 })
  } catch (error) {
    if (codeOf(error) !== 'NoSuchBucket') throw new FileStoreError(`The PDF storage (S3) at ${env.s3.endpoint} did not answer as expected (${codeOf(error) ?? error}).`, { cause: error })
    // Bun has no call for this. In this style the address ends in the key, so the key is the bucket to make. Without the style Bun 1.3.8 crashes.
    const address = new Bun.S3Client({ ...env.s3, virtualHostedStyle: true }).presign(env.s3.bucket, { method: 'PUT' })
    const made = await request(fetch(address, { method: 'PUT' }))
    if (!made.ok) throw new FileStoreError(`The bucket ${env.s3.bucket} could not be made (${made.status}).`)
  }
}

export const saveFile = (paperUid: string, pdf: Uint8Array) => request(bucket.write(keyOf(paperUid), pdf, { type: 'application/pdf' }))

/** Null if there is no file of this paper. */
export async function readFile(paperUid: string): Promise<Uint8Array<ArrayBuffer> | null> {
  try {
    return await bucket.file(keyOf(paperUid)).bytes()
  } catch (error) {
    if (codeOf(error) === 'NoSuchKey') return null
    return request(Promise.reject(error))
  }
}

export async function deleteFile(paperUid: string) {
  await request(bucket.delete(keyOf(paperUid)))
  await rm(oldPath(paperUid), { force: true })
}

/** Copies the files of these papers from the folder where they were before S3. The folder keeps them. Returns how many. */
export async function copyOldFiles(paperUids: string[]): Promise<number> {
  const names = new Set(await readdir(env.uploadDir).catch((error) => {
    if (codeOf(error) === 'ENOENT') return []
    throw error
  }))
  let copied = 0
  for (const uid of paperUids) {
    if (!names.has(keyOf(uid)) || (await request(bucket.exists(keyOf(uid))))) continue
    await saveFile(uid, await Bun.file(oldPath(uid)).bytes())
    copied++
  }
  return copied
}
