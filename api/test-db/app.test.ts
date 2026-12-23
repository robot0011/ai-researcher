import './setup'
import { makePdf } from './make-pdf'
import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test'
import { readdir } from 'node:fs/promises'
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace-base'

const { app } = await import('../src/app')
const { closeDatabase, prepareDatabase } = await import('../src/db')
const { closeGraph, prepareGraph } = await import('../src/graph')
const { env } = await import('../src/env')
const { startTracing } = await import('../src/tracing')

process.env.OPENROUTER_API_KEY = 'test'

// Stand-in for OpenRouter: text about cats and text about rockets point in different directions.
let failWith: string | null = null
let lastPrompt = ''
const fakeFetch = async (url: string | URL | Request, init?: RequestInit) => {
  if (failWith) return Response.json({ error: { message: failWith } }, { status: 402 })
  const body = JSON.parse(String(init?.body))
  if (String(url).endsWith('/embeddings')) {
    const vector = (text: string) => Array.from({ length: 768 }, (_, i) => (i === (/cat/i.test(text) ? 0 : 1) ? 1 : 0))
    return Response.json({ data: body.input.map((text: string, index: number) => ({ index, embedding: vector(text) })), usage: { prompt_tokens: 3, cost: 0.0001 } })
  }
  if (body.tools) {
    const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2, cost: 0.001 }
    const last = body.messages.at(-1)
    lastPrompt = last.content
    const call = (id: string, name: string, args: object) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } })
    const message = last.role === 'tool'
      ? { role: 'assistant', content: 'Cats sleep [1]. Invented [9].' }
      : { role: 'assistant', content: null, tool_calls: [call('a', 'search_papers', { query: 'cats' }), call('b', 'explore_graph', { topic: 'zoo' })] }
    return Response.json({ id: 'x', object: 'chat.completion', model: 'm', choices: [{ index: 0, finish_reason: 'stop', message }], usage })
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
  return Response.json({ choices: [{ message: { content: 'Cats sleep [1].' } }], usage: { prompt_tokens: 20, completion_tokens: 4, cost: 0.002 } })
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
  await Promise.all([prepareDatabase(), prepareGraph()])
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
  expect(answer.body.citations[0]).toMatchObject({ page_number: 2, paper_uid: body.paper_uid, text: 'Cats sleep all day' })
  expect(answer.body.citations[0].score).toBeCloseTo(1)
  expect(lastPrompt).toContain('Cats sleep all day')
  const evidence = answer.body.subgraph.nodes.filter((n: any) => n.label === 'Evidence')
  expect(evidence.map((n: any) => n.id).sort()).toEqual(answer.body.citations.map((c: any) => c.chunk_uid).sort())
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

const askAgent = async (message: string, library = 'lib_default') => {
  const response = await app.handle(new Request('http://localhost/api/chat/agent', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message, library_uid: library }),
  }))
  return (await response.text()).trim().split('\n').map((line) => JSON.parse(line))
}

test('the agent streams its steps and cites only sources it found in the library', async () => {
  const other = (await call('POST', '/api/libraries', { name: 'Private' })).body.library_uid
  const hidden = await upload(makePdf(['Secret cats']), other)
  await settled(hidden.body.paper_uid)

  const [calls, results, answer] = await askAgent('What do cats do?')
  expect(calls.calls.map((c: any) => [c.tool, c.input])).toEqual([['search_papers', 'cats'], ['explore_graph', 'zoo']])
  expect(results.results.map((r: any) => [r.found, r.added, r.error])).toEqual([[2, 2, undefined], [2, 0, undefined]])
  expect(answer).toMatchObject({ type: 'answer', content: 'Cats sleep [1]. Invented.', cost: 0.002, stopped: null })
  expect(answer.citations).toHaveLength(1)
  expect(answer.citations[0]).toMatchObject({ number: 1, page_number: 2, text: 'Cats sleep all day' })
  expect(answer.subgraph.nodes.some((n: any) => n.label === 'Finding')).toBe(true)
  expect(lastPrompt).toContain('Claim: ')
  expect(JSON.stringify([results, answer])).not.toContain('Secret')
  await call('DELETE', `/api/libraries/${other}`)

  const { read, top, tree, all, sent } = await traceOf('run-research-agent')
  expect(tree.filter(([, , parent]) => parent === 'run-research-agent').map(([name, type]) => `${type} ${name}`).sort())
    .toEqual(['generation search-or-answer', 'generation search-or-answer', 'tool explore_graph', 'tool search_papers'])
  expect(tree).toContainEqual(['embed-texts', 'embedding', 'search_papers'])
  expect([read(top, 'input'), read(top, 'output')]).toEqual(['What do cats do?', 'Cats sleep [1]. Invented.'])
  const steps = all.filter((s) => s.name === 'search-or-answer')
  expect(read(steps[0]!, 'output')).toContain('search_papers')
  expect(JSON.parse(read(steps[1]!, 'cost_details')!)).toEqual({ total: 0.001 })
  const toolMessages = JSON.parse(read(steps[1]!, 'input')!).filter((m: any) => m.role === 'tool')
  expect(toolMessages.map((m: any) => m.tool_call_id)).toEqual(['a', 'b'])
  expect(sent).not.toContain('Cats sleep all day')
  expect(sent).toContain('[text not sent]')
  expect(sent).toContain('Findings in these passages: [not sent]')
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
