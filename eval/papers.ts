// Indexes the sample papers in the test databases. What OpenRouter returned is kept in eval/results/cache,
// so a paper is paid for once. A new prompt, model or way of cutting passages makes a new request, and is paid again.
import { fileURLToPath } from 'node:url'
import { Glob } from 'bun'

type Send = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export function cachedFetch(send: Send, folder: string) {
  let spent = 0
  const fetch: Send = async (input, init) => {
    if (typeof init?.body !== 'string') return send(input, init)
    const key = new Bun.CryptoHasher('sha256').update(`${input}\n${init.body}`).digest('hex')
    const file = Bun.file(`${folder}/${key}.json`)
    if (await file.exists()) return new Response(await file.text(), { headers: { 'content-type': 'application/json' } })
    const response = await send(input, init)
    const text = await response.text()
    // OpenRouter can report a failure inside a 200 response.
    if (response.ok) {
      const body = JSON.parse(text) as { error?: unknown; usage?: { cost?: number } }
      spent += body.usage?.cost ?? 0
      if (!body.error) await Bun.write(file, text)
    }
    return new Response(text, { status: response.status, headers: { 'content-type': 'application/json' } })
  }
  return { fetch, spent: () => spent }
}

const PAPERS_AT_ONCE = 4
const MAX_INDEX_COST = Number(process.env.MAX_INDEX_COST ?? 0.4)

/** LIBRARY=50 adds the papers of sample_papers/more after the first 20, whose graph then stays the same. */
export const BASE_SIZE = 20
export const librarySize = Number(process.env.LIBRARY ?? BASE_SIZE)
if (![BASE_SIZE, 50].includes(librarySize)) throw new Error('LIBRARY must be 20 or 50')

export const listAnswersFile = (size: number) => Bun.file(new URL(`results/lists-answers-${size}.json`, import.meta.url))

/** Returns the arXiv id of each indexed paper. Import `api/test-db/setup` first. */
export async function indexSamplePapers({ graph, only = '' }: { graph: boolean; only?: string }): Promise<Map<string, string>> {
  const { db } = await import('../api/src/db')
  const { indexPaper, savePaper } = await import('../api/src/papers')
  const { libraries, papers } = await import('../api/src/schema')
  const { env } = await import('../api/src/env')
  const [library] = await db.select().from(libraries)
  if (!library) throw new Error('The default library is missing.')

  const folder = fileURLToPath(new URL('../sample_papers', import.meta.url))
  const inFolder = (path: string) => [...new Glob('*.pdf').scanSync(`${folder}/${path}`)].filter((name) => name.startsWith(only)).sort().map((name) => path + name)
  const names = [...inFolder(''), ...(librarySize > BASE_SIZE ? inFolder('more/') : [])]
  if (!only && librarySize > BASE_SIZE && names.length !== librarySize) throw new Error(`Found ${names.length} papers instead of ${librarySize}.`)
  const arxivId = new Map<string, string>()
  const realFetch = globalThis.fetch
  const cache = cachedFetch((input, init) => {
    if (cache.spent() >= MAX_INDEX_COST) throw new Error(`Stopped, because indexing cost $${MAX_INDEX_COST}.`)
    return realFetch(input, init)
  }, fileURLToPath(new URL('results/cache', import.meta.url)))
  // Qdrant answers differently each time, so only OpenRouter is kept.
  const fetch: Send = (input, init) => (String(input).startsWith(env.openRouterUrl) ? cache.fetch(input, init) : realFetch(input, init))
  globalThis.fetch = Object.assign(fetch, { preconnect: realFetch.preconnect })
  // Another provider may write the answers, but the papers keep the graph that is in the cache.
  const { chatUrl, chatModel } = env
  Object.assign(env, { chatUrl: env.openRouterUrl, chatModel: env.openRouterModel })
  try {
    // The graph depends on the order of the papers, so they come one by one and every run gets the same graph.
    await Promise.all(Array.from({ length: graph ? 1 : PAPERS_AT_ONCE }, async () => {
      for (let path = names.shift(); path; path = names.shift()) {
        const pdf = await Bun.file(`${folder}/${path}`).bytes()
        const name = path.replace('more/', '')
        const paper = await savePaper(library.id, name, pdf)
        arxivId.set(paper.uid, name.split('_')[0] ?? name)
        await indexPaper(paper, pdf, { graph })
      }
    }))
  } finally {
    globalThis.fetch = realFetch
    Object.assign(env, { chatUrl, chatModel })
  }
  for (const paper of await db.select().from(papers)) {
    if (paper.status !== 'indexed') throw new Error(`${paper.title}: ${paper.errorMessage}`)
  }
  console.log(`${arxivId.size} papers indexed, $${cache.spent().toFixed(4)} paid`)
  return arxivId
}
