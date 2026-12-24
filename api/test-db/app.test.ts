import './setup'
import { makePdf } from './make-pdf'
import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test'
import { readdir, rm } from 'node:fs/promises'
import { eq } from 'drizzle-orm'
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace-base'

const { app } = await import('../src/app')
const { closeDatabase, db, prepareDatabase } = await import('../src/db')
const { closeGraph, prepareGraph } = await import('../src/graph')
const { env } = await import('../src/env')
const { reindexPaper, restoreVectors } = await import('../src/papers')
const { chunks, papers } = await import('../src/schema')
const { startTracing } = await import('../src/tracing')
const { countVectors, deletePaperVectors, prepareVectors } = await import('../src/vectors')

process.env.OPENROUTER_API_KEY = 'test'

// Stand-in for OpenRouter: text about cats and text about rockets point in different directions.
let failWith: string | null = null
let qdrantIsDown = false
const realFetch = globalThis.fetch
let lastPrompt = ''
let quickReply = 'Cats sleep [1].'
let arxivPdf: Uint8Array<ArrayBuffer> | null = null
let route: object = { mode: 'quick' }
const fakeFetch = async (url: string | URL | Request, init?: RequestInit) => {
  if (String(url instanceof Request ? url.url : url).startsWith(env.qdrantUrl)) {
    if (qdrantIsDown) throw new TypeError('Unable to connect')
    return realFetch(url, init)
  }
  if (String(url).startsWith('https://export.arxiv.org/')) {
    return new Response('<feed><entry><id>http://arxiv.org/abs/2005.11401v4</id><title>Cats on arXiv</title><summary>Hidden abstract</summary><published>2020-05-22</published></entry></feed>')
  }
  if (String(url) === 'https://arxiv.org/pdf/2005.11401v4') return arxivPdf ? new Response(arxivPdf) : new Response('gone', { status: 404 })
  if (failWith) return Response.json({ error: { message: failWith } }, { status: 402 })
  const body = JSON.parse(String(init?.body))
  if (String(url).endsWith('/embeddings')) {
    const vector = (text: string) => Array.from({ length: 768 }, (_, i) => (i === (/cat/i.test(text) ? 0 : 1) ? 1 : 0))
    return Response.json({ data: body.input.map((text: string, index: number) => ({ index, embedding: vector(text) })), usage: { prompt_tokens: 3, cost: 0.0001 } })
  }
  if (String(url).endsWith('/rerank')) {
    const results = body.documents.map((text: string, index: number) => ({ index, relevance_score: /best/.test(text) ? 1 : 0.5 - index / 100 }))
    return Response.json({ results, usage: { total_tokens: 7, cost: 0.0003 } })
  }
  if (body.tools) {
    const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2, cost: 0.001 }
    const last = body.messages.at(-1)
    lastPrompt = last.content
    const call = (id: string, name: string, args: object) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } })
    const searched = body.messages.filter((m: any) => m.role === 'tool').length
    const message = body.tools[0].function.name === 'search_arxiv'
      ? searched > 0 ? { role: 'assistant', content: '[1] Explains cats.' } : { role: 'assistant', content: null, tool_calls: [call('s', 'search_arxiv', { query: 'cats sleep' })] }
      : searched > 1
      ? { role: 'assistant', content: 'Cats sleep [1]. Invented [9].' }
      : { role: 'assistant', content: null, tool_calls: [call('a', 'search_papers', { query: 'cats' }), call('b', 'explore_graph', { topic: 'zoo' })] }
    return Response.json({ id: 'x', object: 'chat.completion', model: 'm', choices: [{ index: 0, finish_reason: 'stop', message }], usage })
  }
  const system: string = body.messages[0].content
  if (/"mode": /.test(system)) {
    return Response.json({ choices: [{ message: { content: JSON.stringify({ language: 'Indonesian', ...route }) } }], usage: { cost: 0.0005 } })
  }
  if (/Reply with only JSON: {"language"/.test(system)) {
    return Response.json({ choices: [{ message: { content: '{"language": "English"}' } }], usage: { cost: 0.0001 } })
  }
  if (/"topic": "token cost"/.test(system)) {
    return Response.json({ choices: [{ message: { content: JSON.stringify({ language: 'English', topic: null }) } }], usage: { cost: 0.001 } })
  }
  if (/"notes": \[\{"kind"/.test(system)) {
    const kind = 1
    return Response.json({ choices: [{ message: { content: JSON.stringify({ notes: [{ kind, text: 'Private note', sources: [1] }] }) } }], usage: { cost: 0.001 } })
  }
  if (/"points"|"ideas"/.test(system)) {
    return Response.json({ choices: [{ message: { content: JSON.stringify({ points: [{ text: 'Both differ', notes: [1, 2] }], gaps: [{ title: 'Gap', text: 'Missing', notes: [1] }] }) } }], usage: { cost: 0.001 } })
  }
  if (body.response_format) {
    const passages: string[] = body.messages[1].content.split('\n\n')
    return Response.json({ choices: [{ message: { content: JSON.stringify({
      concepts: [{ name: 'Animals', description: 'Living things' }],
      findings: passages.map((p, i) => ({
        claim: `Claim: ${p}`, passage: i + 1, concepts: ['Animals'], datasets: ['Zoo'], metrics: [{ name: 'speed', value: i + 1 }],
      })),
    }) } }] })
  }
  lastPrompt = body.messages[1].content
  return Response.json({ choices: [{ message: { content: quickReply } }], usage: { prompt_tokens: 20, completion_tokens: 4, cost: 0.002 } })
}

const call = async (method: string, path: string, body?: unknown) => {
  const form = body instanceof FormData
  const response = await app.handle(
    new Request(`http://localhost${path}`, {
      method,
      headers: body && !form ? { 'content-type': 'application/json' } : {},
      body: form ? body : body ? JSON.stringify(body) : undefined,
    }),
  )
  return { status: response.status, body: await response.json() as any }
}
const upload = (bytes: Uint8Array<ArrayBuffer>, library = 'lib_default') => {
  const form = new FormData()
  form.append('file', new File([bytes], 'my paper.pdf', { type: 'application/pdf' }))
  form.append('library_uid', library)
  return call('POST', '/api/papers/upload', form)
}
const settled = async (uid: string) => {
  for (let i = 0; i < 100; i++) {
    const paper = (await call('GET', '/api/papers')).body.find((p: any) => p.paper_uid === uid)
    if (paper.status !== 'processing') return paper
    await Bun.sleep(50)
  }
  throw new Error('The paper never finished indexing')
}

// Receives what Langfuse would, after the passages are removed.
const traces = new InMemorySpanExporter()
const stopTracing = startTracing({ publicKey: 'p', secretKey: 's', baseUrl: 'http://127.0.0.1:1' }, traces)
const traceOf = async (root: string) => {
  for (let i = 0; i < 100; i++) {
    const spans = traces.getFinishedSpans()
    const top = spans.findLast((s) => s.name === root)
    if (top) {
      const all = spans.filter((s) => s.spanContext().traceId === top.spanContext().traceId)
      const read = (s: (typeof all)[number], key: string) => s.attributes[`langfuse.observation.${key}`] as string | undefined
      const parent = (s: (typeof all)[number]) => all.find((p) => p.spanContext().spanId === s.parentSpanContext?.spanId)?.name
      return { all, top, read, tree: all.map((s) => [s.name, read(s, 'type'), parent(s)]), sent: JSON.stringify(all.map((s) => [s.name, s.attributes, s.status])) }
    }
    await Bun.sleep(50)
  }
  throw new Error(`No trace called ${root}`)
}

const fetchSpy = spyOn(globalThis, 'fetch')
beforeAll(async () => {
  fetchSpy.mockImplementation(fakeFetch as unknown as typeof fetch)
  await Promise.all([prepareDatabase(), prepareGraph(), prepareVectors()])
})
afterAll(async () => {
  fetchSpy.mockRestore()
  await stopTracing()
  await Promise.all([closeDatabase(), closeGraph()])
})

test('indexes a PDF and answers with the page the text is on', async () => {
  const { body } = await upload(makePdf(['Rockets fly to orbit', 'Cats sleep all day']))
  const paper = await settled(body.paper_uid)
  expect(paper).toMatchObject({ status: 'indexed', total_pages: 2, total_chunks: 2, total_entities: 3, library_uid: 'lib_default' })

  const answer = await call('POST', '/api/chat/message', { message: 'What do cats do?', library_uid: 'lib_default' })
  expect(answer.status).toBe(200)
  expect(answer.body.content).toBe('Cats sleep [1].')
  expect(answer.body.citations[0]).toMatchObject({ page_number: 2, paper_uid: body.paper_uid, title: paper.title, text: 'Cats sleep all day' })
  expect(answer.body.citations[0].score).toBeCloseTo(1)
  expect(lastPrompt).toContain('Cats sleep all day')
  const evidence = answer.body.subgraph.nodes.filter((n: any) => n.label === 'Evidence')
  // Two passages went to the model, but the answer cites only the first.
  expect(answer.body.citations).toHaveLength(2)
  expect(evidence.map((n: any) => n.id)).toEqual([answer.body.citations[0].chunk_uid])
})

test('traces indexing and a quick answer without the text of the paper', async () => {
  const indexing = await traceOf('index-paper')
  expect(indexing.tree).toContainEqual(['embed-texts', 'embedding', 'index-paper'])
  expect(indexing.tree).toContainEqual(['extract-findings', 'generation', 'index-paper'])
  expect(indexing.sent).not.toContain('Cats sleep all day')

  traces.reset()
  await call('POST', '/api/chat/message', { message: 'What do cats do?', library_uid: 'lib_default' })
  const { all, top, read, tree, sent } = await traceOf('answer-question')
  expect(tree).toContainEqual(['answer-question', 'chain', undefined])
  expect(tree).toContainEqual(['retrieve-passages', 'retriever', 'answer-question'])
  expect(tree).toContainEqual(['embed-texts', 'embedding', 'retrieve-passages'])
  expect(tree).toContainEqual(['generate-answer', 'generation', 'answer-question'])
  expect([read(top, 'input'), read(top, 'output')]).toEqual(['What do cats do?', 'Cats sleep [1].'])
  const answer = all.find((s) => s.name === 'generate-answer')!
  expect(read(answer, 'model.name')).toBe(env.chatModel)
  expect(JSON.parse(read(answer, 'usage_details')!)).toMatchObject({ input: 20, output: 4 })
  expect(JSON.parse(read(answer, 'cost_details')!)).toEqual({ total: 0.002 })
  expect(sent).toContain('Rockets fly to orbit p.2')
  expect(sent).not.toContain('Cats sleep all day')
})

test('sends the original PDF of a paper that exists, and nothing else', async () => {
  const pdf = makePdf(['A page to open'])
  const { body } = await upload(pdf)
  await settled(body.paper_uid)
  const open = (uid: string) => app.handle(new Request(`http://localhost/api/papers/${uid}/file`))

  const response = await open(body.paper_uid)
  expect([response.status, response.headers.get('content-type')]).toEqual([200, 'application/pdf'])
  expect(response.headers.get('content-disposition')).toStartWith('inline')
  expect(await response.bytes()).toEqual(pdf)

  expect((await open('paper_missing')).status).toBe(404)
  expect((await open(encodeURIComponent(`../${env.uploadDir.split(/[\\/]/).at(-1)}/${body.paper_uid}`))).status).toBe(404)
  await rm(`${env.uploadDir}/${body.paper_uid}.pdf`)
  expect((await open(body.paper_uid)).status).toBe(404)
  await call('DELETE', `/api/papers/${body.paper_uid}`)
})

test('indexing again replaces the passages and graph, and a failure keeps the old ones', async () => {
  const pdf = makePdf(['Dogs run far'])
  const { body } = await upload(pdf)
  await settled(body.paper_uid)
  const [paper] = await db.select().from(papers).where(eq(papers.uid, body.paper_uid))
  await db.update(chunks).set({ text: 'old passage' }).where(eq(chunks.paperId, paper!.id))
  const passages = async () => (await db.select().from(chunks).where(eq(chunks.paperId, paper!.id))).map((c) => c.text)
  const findings = async () =>
    (await call('GET', `/api/graph?paper_uid=${body.paper_uid}`)).body.nodes.filter((n: any) => n.label === 'Finding').length

  failWith = 'no credits'
  await expect(reindexPaper(paper!, pdf)).rejects.toThrow('no credits')
  failWith = null
  expect([await passages(), await findings(), (await settled(body.paper_uid)).status]).toEqual([['old passage'], 1, 'indexed'])

  await reindexPaper(paper!, pdf)
  expect([await passages(), await findings()]).toEqual([['Dogs run far'], 1])
  await call('DELETE', `/api/papers/${body.paper_uid}`)
})

test('restores passages that Qdrant lost, without paying for embeddings again', async () => {
  const { body } = await upload(makePdf(['Rockets burn fuel', 'Cats climb trees']))
  await settled(body.paper_uid)
  expect(await countVectors(body.paper_uid)).toBe(2)
  await deletePaperVectors([body.paper_uid])
  expect(await countVectors(body.paper_uid)).toBe(0)

  failWith = 'must not be called'
  try {
    expect(await restoreVectors()).toBe(2)
    expect(await restoreVectors()).toBe(0)
  } finally {
    failWith = null
  }
  const answer = await call('POST', '/api/chat/message', { message: 'cats?', paper_uid: body.paper_uid })
  expect(answer.body.citations[0].text).toBe('Cats climb trees')
  await call('DELETE', `/api/papers/${body.paper_uid}`)
  expect(await countVectors(body.paper_uid)).toBe(0)
})

test('indexing a shorter version again leaves no old vectors behind', async () => {
  const { body } = await upload(makePdf(['Dogs run', 'Dogs sleep', 'Dogs eat']))
  await settled(body.paper_uid)
  const [paper] = await db.select().from(papers).where(eq(papers.uid, body.paper_uid))
  await reindexPaper(paper!, makePdf(['Cats only']))
  expect(await countVectors(body.paper_uid)).toBe(1)
  await call('DELETE', `/api/papers/${body.paper_uid}`)
})

test('says that Qdrant is down, and keeps a paper whose vectors could not be deleted', async () => {
  const { body } = await upload(makePdf(['Cats wait']))
  await settled(body.paper_uid)
  qdrantIsDown = true
  try {
    const answer = await call('POST', '/api/chat/message', { message: 'cats?' })
    expect([answer.status, answer.body.detail]).toEqual([503, 'The vector database (Qdrant) is not available'])
    expect((await call('DELETE', `/api/papers/${body.paper_uid}`)).status).toBe(503)
    const lost = await upload(makePdf(['Cats hide']))
    expect((await settled(lost.body.paper_uid)).status).toBe('failed')
    qdrantIsDown = false
    await call('DELETE', `/api/papers/${lost.body.paper_uid}`)
  } finally {
    qdrantIsDown = false
  }
  expect((await settled(body.paper_uid)).status).toBe('indexed')
  expect((await call('DELETE', `/api/papers/${body.paper_uid}`)).status).toBe(200)
})

test('each finding links only to its own evidence and metric', async () => {
  const { nodes, edges } = (await call('GET', '/api/graph?library_uid=lib_default')).body
  const labels = nodes.map((n: any) => n.label).sort()
  expect(labels).toEqual(['Concept', 'Dataset', 'Evidence', 'Evidence', 'Finding', 'Finding', 'Metric', 'Metric', 'Paper'])
  const cats = nodes.find((n: any) => n.label === 'Finding' && n.properties.claim.includes('Cats'))
  const linked = (type: string) => edges.filter((e: any) => e.source === cats.id && e.type === type)
    .map((e: any) => nodes.find((n: any) => n.id === e.target).properties)
  expect(linked('EVIDENCED_BY')).toEqual([expect.objectContaining({ page: 2, text: 'Cats sleep all day' })])
  expect(linked('REPORTS_METRIC')).toEqual([expect.objectContaining({ name: 'speed', value: '2' })])
  expect(nodes.find((n: any) => n.label === 'Concept').properties.description).toBe('Living things')
})

test('follows a shared concept to a passage in another paper, inside the library only', async () => {
  const library = (await call('POST', '/api/libraries', { name: 'Linked' })).body.library_uid
  const many = await upload(makePdf(Array.from({ length: 5 }, (_, i) => `Cats number ${i}`)), library)
  await settled(many.body.paper_uid)
  const other = await upload(makePdf(['Rockets fly far']), library)
  await settled(other.body.paper_uid)

  const answer = await call('POST', '/api/chat/message', { message: 'cats?', library_uid: library })
  expect(answer.body.citations).toHaveLength(6)
  expect(answer.body.citations[5]).toMatchObject({ paper_uid: other.body.paper_uid, text: 'Rockets fly far' })
  expect(answer.body.citations[5].via.sort()).toEqual(['Animals', 'Zoo'])
  expect(answer.body.citations[0].via).toBeUndefined()

  await call('DELETE', `/api/libraries/${library}`)
  expect((await call('GET', '/api/graph')).body.nodes).toHaveLength(9)
})

test('reads more passages than it shows, and the reranker picks the ones it shows', async () => {
  const library = (await call('POST', '/api/libraries', { name: 'Many' })).body.library_uid
  await settled((await upload(makePdf([...Array.from({ length: 8 }, (_, i) => `Cats number ${i}`), 'The best rockets']), library)).body.paper_uid)
  traces.reset()
  const answer = await call('POST', '/api/chat/message', { message: 'cats?', library_uid: library })
  // The vector search alone puts the passage about rockets last of nine.
  expect(answer.body.citations[0].text).toBe('The best rockets')
  const { all, read, tree, sent } = await traceOf('answer-question')
  expect(tree).toContainEqual(['rerank-passages', 'generation', 'retrieve-passages'])
  expect(JSON.parse(read(all.find((s) => s.name === 'rerank-passages')!, 'cost_details')!)).toEqual({ total: 0.0003 })
  expect(sent).not.toContain('The best rockets')

  const [, results] = await askAgent('cats?', library)
  expect(results.results[0].found).toBe(5)
  await call('DELETE', `/api/libraries/${library}`)
})

test('searches only the chosen library, and deleting it removes its papers and files', async () => {
  const library = (await call('POST', '/api/libraries', { name: ' Other ' })).body
  expect(library.name).toBe('Other')
  const empty = await call('POST', '/api/chat/message', { message: 'cats?', library_uid: library.library_uid })
  expect(empty.body.citations).toEqual([])

  const { body } = await upload(makePdf(['Other cats run']), library.library_uid)
  await settled(body.paper_uid)
  const answer = await call('POST', '/api/chat/message', { message: 'cats?', library_uid: library.library_uid })
  expect(answer.body.citations.map((c: any) => c.text)).toEqual(['Other cats run'])

  expect(await readdir(env.uploadDir)).toContain(`${body.paper_uid}.pdf`)
  expect((await call('DELETE', `/api/libraries/${library.library_uid}`)).body.deleted_papers).toBe(1)
  expect(await readdir(env.uploadDir)).not.toContain(`${body.paper_uid}.pdf`)
  expect((await call('GET', '/api/papers')).body).toHaveLength(1)
})

const askAgent = async (message: string, library = 'lib_default', chat_uid?: string) => {
  const response = await app.handle(new Request('http://localhost/api/chat/agent', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message, library_uid: library, chat_uid }),
  }))
  return (await response.text()).trim().split('\n').map((line) => JSON.parse(line))
}

test('the agent streams its steps and cites only sources it found in the library', async () => {
  const other = (await call('POST', '/api/libraries', { name: 'Private' })).body.library_uid
  const hidden = await upload(makePdf(['Secret cats']), other)
  await settled(hidden.body.paper_uid)

  const [first, firstResults, calls, results, answer] = await askAgent('What do cats do?')
  expect(first.calls.map((c: any) => [c.tool, c.input])).toEqual([['search_papers', 'What do cats do?']])
  expect(firstResults.results.map((r: any) => [r.found, r.added])).toEqual([[2, 2]])
  expect(calls.calls.map((c: any) => [c.tool, c.input])).toEqual([['search_papers', 'cats'], ['explore_graph', 'zoo']])
  expect(results.results.map((r: any) => [r.found, r.added, r.error])).toEqual([[2, 0, undefined], [2, 0, undefined]])
  expect(answer).toMatchObject({ type: 'answer', content: 'Cats sleep [1]. Invented.', cost: 0.002, stopped: null })
  expect(answer.citations).toHaveLength(1)
  expect(answer.citations[0]).toMatchObject({ number: 1, page_number: 2, text: 'Cats sleep all day' })
  expect(answer.subgraph.nodes.some((n: any) => n.label === 'Finding')).toBe(true)
  expect(lastPrompt).toContain('Claim: ')
  expect(JSON.stringify([results, answer])).not.toContain('Secret')
  await call('DELETE', `/api/libraries/${other}`)

  const { read, top, tree, all, sent } = await traceOf('run-research-agent')
  expect(tree.filter(([, , parent]) => parent === 'run-research-agent').map(([name, type]) => `${type} ${name}`).sort())
    .toEqual(['generation search-or-answer', 'generation search-or-answer', 'tool explore_graph', 'tool search_papers', 'tool search_papers'])
  expect(tree).toContainEqual(['embed-texts', 'embedding', 'search_papers'])
  expect(all.map((s) => read(s, 'metadata.tools')).filter(Boolean).join()).not.toContain('search_arxiv')
  expect([read(top, 'input'), read(top, 'output')]).toEqual(['What do cats do?', 'Cats sleep [1]. Invented.'])
  const steps = all.filter((s) => s.name === 'search-or-answer')
  expect(read(steps[0]!, 'output')).toContain('search_papers')
  expect(JSON.parse(read(steps[1]!, 'cost_details')!)).toEqual({ total: 0.001 })
  const toolMessages = JSON.parse(read(steps[1]!, 'input')!).filter((m: any) => m.role === 'tool')
  expect(toolMessages.map((m: any) => m.tool_call_id)).toEqual(['first', 'a', 'b'])
  expect(sent).not.toContain('Cats sleep all day')
  expect(sent).toContain('[text not sent]')
  expect(sent).toContain('Findings in these passages: [not sent]')
})

test('keeps every chat with its sources, and deletes it with the chat or the library', async () => {
  const library = (await call('POST', '/api/libraries', { name: 'Chats' })).body.library_uid
  await settled((await upload(makePdf(['Cats like boxes']), library)).body.paper_uid)
  const list = async (uid = library) => (await call('GET', `/api/chats?library_uid=${uid}`)).body
  const ask = (message: string, chat_uid?: string, library_uid = library) => call('POST', '/api/chat/message', { message, library_uid, chat_uid })

  const first = (await ask('What do cats like?')).body
  const second = (await askAgent('And why?', library, first.chat_uid)).at(-1)
  expect(second.chat_uid).toBe(first.chat_uid)
  const newer = (await ask('Something else')).body
  expect((await list()).map((c: any) => [c.chat_uid, c.title])).toEqual([[newer.chat_uid, 'Something else'], [first.chat_uid, 'What do cats like?']])

  const { body: chat } = await call('GET', `/api/chats/${first.chat_uid}`)
  expect(chat.library_uid).toBe(library)
  expect(chat.messages.map((m: any) => [m.role, m.content])).toEqual([
    ['user', 'What do cats like?'], ['assistant', first.content], ['user', 'And why?'], ['assistant', second.content],
  ])
  expect(chat.messages[1]).toMatchObject({ citations: JSON.parse(JSON.stringify(first.citations)), subgraph: first.subgraph })
  expect(chat.messages[3].steps.map((s: any) => [s.tool, s.found])).toEqual([['search_papers', 1], ['search_papers', 1], ['explore_graph', 1]])

  // A chat of another library is not continued, and a failed question is not kept.
  const elsewhere = (await ask('Cats?', first.chat_uid, 'lib_default')).body.chat_uid
  expect(elsewhere).not.toBe(first.chat_uid)
  await call('DELETE', `/api/chats/${elsewhere}`)
  failWith = 'no credits'
  expect((await ask('Broken', first.chat_uid)).status).toBe(502)
  failWith = null
  expect((await call('GET', `/api/chats/${first.chat_uid}`)).body.messages).toHaveLength(4)

  expect((await call('DELETE', `/api/chats/${newer.chat_uid}`)).status).toBe(200)
  expect((await call('DELETE', `/api/chats/${newer.chat_uid}`)).status).toBe(404)
  await call('DELETE', `/api/libraries/${library}`)
  expect((await call('GET', `/api/chats/${first.chat_uid}`)).status).toBe(404)
})

test('compares papers of one library, keeps the answer in the chat, and sends no notes to Langfuse', async () => {
  const library = (await call('POST', '/api/libraries', { name: 'Tasks' })).body.library_uid
  const uids: string[] = []
  for (const pages of [['Cats sleep long', 'Hidden body text'], ['Rockets fly far']]) {
    const { body } = await upload(makePdf(pages), library)
    await settled(body.paper_uid)
    uids.push(body.paper_uid)
  }
  const send = (task: string, paper_uids: string[]) => app.handle(new Request('http://localhost/api/chat/task', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ task, message: 'Compare them', library_uid: library, paper_uids }),
  }))
  const read = async (response: Response) => (await response.text()).trim().split('\n').map((line) => JSON.parse(line))

  traces.reset()
  const events = await read(await send('compare', uids))
  const answer = events.at(-1)
  expect(answer).toMatchObject({ type: 'answer', cost: 0.004 })
  expect(answer.content).toContain('| **Problem** | Private note [1] | Private note [2] |')
  expect(answer.citations.map((c: any) => [c.number, c.paper_uid, c.text])).toEqual([[1, uids[0], 'Cats sleep long'], [2, uids[1], 'Rockets fly far']])
  expect(answer.subgraph.nodes.length).toBeGreaterThan(0)
  const { body: chat } = await call('GET', `/api/chats/${answer.chat_uid}`)
  expect(chat.messages[1].content).toBe(answer.content)
  expect(chat.messages[1].steps.map((s: any) => [s.tool, s.found])).toEqual([['read_paper', 1], ['read_paper', 1], ['combine_notes', 1]])

  const { tree, sent } = await traceOf('run-compare-task')
  expect(tree.filter(([name]) => name === 'read-paper')).toHaveLength(2)
  expect(tree).toContainEqual(['combine-notes', 'generation', 'run-compare-task'])
  for (const text of ['Private note', 'Both differ', 'Hidden body text']) expect(sent).not.toContain(text)

  expect((await read(await send('gaps', [uids[0]!]))).at(-1).content).toContain('1. **Gap.** Missing [1]')
  expect((await send('compare', [uids[0]!])).status).toBe(400)
  expect((await send('compare', [uids[0]!, uids[0]!])).status).toBe(400)
  const [other] = (await call('GET', '/api/papers?library_uid=lib_default')).body
  expect((await send('compare', [uids[0]!, other.paper_uid])).status).toBe(400)

  failWith = 'no credits'
  expect((await read(await send('compare', uids))).at(-1)).toMatchObject({ type: 'error', detail: expect.stringContaining('no credits') })
  failWith = null
  await call('DELETE', `/api/libraries/${library}`)
})

test('auto chooses a mode, shows and saves the choice, and asks for papers when they are unclear', async () => {
  const library = (await call('POST', '/api/libraries', { name: 'Auto' })).body.library_uid
  const uids: string[] = []
  const add = async (text: string) => {
    const { body } = await upload(makePdf([text]), library)
    await settled(body.paper_uid)
    uids.push(body.paper_uid)
  }
  const ask = async (paper_uid?: string) => {
    const response = await app.handle(new Request('http://localhost/api/chat/auto', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: 'What do cats do?', library_uid: library, paper_uid }),
    }))
    return (await response.text()).trim().split('\n').map((line) => JSON.parse(line))
  }
  const chosen = (mode: string) => [
    { type: 'calls', calls: [{ id: 'route', tool: 'choose_mode', input: mode }] },
    { type: 'results', results: [{ id: 'route', found: 1, added: 1 }] },
  ]

  route = { mode: 'gaps' }
  expect(await ask()).toMatchObject([{ type: 'answer', cost: 0, citations: [] }])

  await add('Cats sleep long')
  await add('Rockets fly far')
  route = { mode: 'quick' }
  traces.reset()
  const quick = await ask()
  expect(quick.slice(0, 2)).toEqual(chosen('quick'))
  expect(quick).toHaveLength(3)
  expect(quick[2]).toMatchObject({ type: 'answer', content: 'Cats sleep [1].', citations: [{ number: 1, text: 'Cats sleep long' }, { number: 2 }] })
  expect(quick[2].cost).toBeCloseTo(0.0025)
  expect(lastPrompt).toEndWith('Write in Indonesian.')
  const { body: chat } = await call('GET', `/api/chats/${quick[2].chat_uid}`)
  expect(chat.messages[1].steps).toMatchObject([{ tool: 'choose_mode', input: 'quick' }])
  const routing = await traceOf('choose-mode')
  expect(JSON.parse(routing.read(routing.top, 'output')!)).toEqual({ mode: 'quick', papers: [] })
  // The answer keeps its own trace, so its name stays the same as without Auto.
  expect((await traceOf('answer-question')).tree).toContainEqual(['answer-question', 'chain', undefined])

  route = { mode: 'agent' }
  const agent = await ask()
  expect(agent.slice(0, 2)).toEqual(chosen('agent'))
  expect(agent.at(-1).cost).toBeCloseTo(0.0025)

  route = { mode: 'compare', papers: [2, 1] }
  const compare = await ask()
  expect(compare.slice(0, 2)).toEqual(chosen('compare'))
  expect(compare[2].calls.map((c: any) => c.id)).toEqual([uids[1], uids[0]])

  const before = (await call('GET', `/api/chats?library_uid=${library}`)).body.length
  route = { mode: 'compare', papers: [1] }
  expect(await ask()).toEqual([{ type: 'needs_papers', task: 'compare', paper_uids: [uids[0]] }])
  expect((await call('GET', `/api/chats?library_uid=${library}`)).body).toHaveLength(before)

  route = { mode: 'gaps' }
  expect((await ask(uids[1]))[2].calls.map((c: any) => c.id)).toEqual([uids[1]])

  route = { mode: 'nonsense' }
  expect(await ask()).toMatchObject([{ type: 'error' }])
  await call('DELETE', `/api/libraries/${library}`)
})

test('suggests papers from arXiv for a question, and adds a chosen one to the library', async () => {
  const library = (await call('POST', '/api/libraries', { name: 'Literature' })).body.library_uid
  const find = async () => {
    const response = await app.handle(new Request('http://localhost/api/chat/literature', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: 'What do cats do?', library_uid: library }),
    }))
    return (await response.text()).trim().split('\n').map((line) => JSON.parse(line))
  }
  traces.reset()
  const [calls, results, answer] = await find()
  expect(calls.calls).toMatchObject([{ tool: 'search_arxiv', input: 'cats sleep' }])
  expect(results.results).toMatchObject([{ found: 1, added: 1 }])
  expect(answer).toMatchObject({ type: 'answer', kind: 'literature', citations: [{ chunk_uid: 'arxiv:2005.11401v4', title: 'Cats on arXiv (2020)', reason: 'Explains cats.' }] })
  expect(answer.cost).toBeCloseTo(0.0021)
  const { body: chat } = await call('GET', `/api/chats/${answer.chat_uid}`)
  expect(chat.messages[1]).toMatchObject({ kind: 'literature', citations: [{ reason: 'Explains cats.' }] })
  const { tree, sent } = await traceOf('run-literature-agent')
  expect(tree).toContainEqual(['search_arxiv', 'tool', 'run-literature-agent'])
  expect(sent).not.toContain('Hidden abstract')

  quickReply = 'Nothing about this [1].\nNOT_IN_LIBRARY'
  await settled((await upload(makePdf(['Rockets only']), library)).body.paper_uid)
  expect((await call('POST', '/api/chat/message', { message: 'cats?', library_uid: library })).body).toMatchObject({ content: 'Nothing about this [1].', missing: true })
  quickReply = 'Cats sleep [1].'

  const add = (arxiv_id: string, library_uid = library) => call('POST', '/api/papers/arxiv', { arxiv_id, library_uid })
  const missing = await add('2005.11401v4')
  expect([missing.status, missing.body.detail]).toEqual([502, expect.stringContaining('404')])
  expect((await add('../../etc')).status).toBe(400)
  expect((await add('2005.11401v4', 'lib_missing')).status).toBe(404)
  expect((await call('GET', `/api/papers?library_uid=${library}`)).body).toHaveLength(1)

  arxivPdf = makePdf(['Cats sleep all night'])
  const added = await add('2005.11401v4')
  expect(added.status).toBe(200)
  expect(await settled(added.body.paper_uid)).toMatchObject({ status: 'indexed', library_uid: library })
  const now = await call('POST', '/api/chat/message', { message: 'What do cats do?', library_uid: library })
  expect(now.body.citations[0].text).toBe('Cats sleep all night')
  await call('DELETE', `/api/libraries/${library}`)
})

test('the agent does not run on an empty library', async () => {
  const empty = (await call('POST', '/api/libraries', { name: 'Empty' })).body.library_uid
  const events = await askAgent('cats?', empty)
  expect(events).toHaveLength(1)
  expect(events[0]).toMatchObject({ type: 'answer', cost: 0, citations: [] })
  await call('DELETE', `/api/libraries/${empty}`)
})

test('shows why indexing or answering failed', async () => {
  traces.reset()
  failWith = 'no credits'
  try {
    const { body } = await upload(makePdf(['Some text']))
    const paper = await settled(body.paper_uid)
    expect(paper.status).toBe('failed')
    expect(paper.error_message).toContain('no credits')
    expect((await call('GET', `/api/graph?paper_uid=${body.paper_uid}`)).body.nodes).toEqual([])
    const answer = await call('POST', '/api/chat/message', { message: 'cats?' })
    expect(answer.status).toBe(502)
    expect(answer.body.detail).toContain('no credits')
    const failed = (await askAgent('cats?')).at(-1)
    expect(failed.type).toBe('error')
    expect(failed.detail).toContain('no credits')
    for (const root of ['index-paper', 'answer-question', 'run-research-agent']) {
      const { top, read } = await traceOf(root)
      expect([read(top, 'status_message'), JSON.stringify(top.status)].join()).toContain('no credits')
    }
  } finally {
    failWith = null
  }
  const { body } = await upload(makePdf(['']))
  expect((await settled(body.paper_uid)).error_message).toContain('may be a scan')
})

test('rejects bad requests with a readable reason', async () => {
  const notPdf = await upload(new TextEncoder().encode('hello'))
  expect([notPdf.status, notPdf.body.detail]).toEqual([400, 'Only PDF files are supported'])
  expect((await upload(makePdf(['x']), 'lib_missing')).status).toBe(404)
  expect((await call('POST', '/api/libraries', { name: '  ' })).status).toBe(400)
  const invalid = await call('POST', '/api/chat/message', { message: '' })
  expect(invalid.status).toBe(422)
  expect(typeof invalid.body.detail).toBe('string')
  expect((await call('DELETE', '/api/libraries/lib_default')).status).toBe(400)
  expect((await call('DELETE', '/api/papers/none')).status).toBe(404)
})
