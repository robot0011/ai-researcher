import './setup'
import { makePdf } from './make-pdf'
import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test'
import { and, eq, sql } from 'drizzle-orm'
import neo4j from 'neo4j-driver'
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace-base'

const { app } = await import('../src/app')
const { closeDatabase, db, prepareDatabase } = await import('../src/db')
const { closeGraph, countOutdatedPapers, prepareGraph } = await import('../src/graph')
const { env } = await import('../src/env')
const { copyOldFiles, readFile } = await import('../src/files')
const { reindexPaper, restoreVectors } = await import('../src/papers')
const { moveOldReviews } = await import('../src/reviews')
const { chatTurns, chunks, libraries, papers, reviews } = await import('../src/schema')
const { loadSettings } = await import('../src/settings')
const { createTools } = await import('../src/tools')
const { startTracing } = await import('../src/tracing')
const { countVectors, deletePaperVectors, prepareVectors } = await import('../src/vectors')

process.env.OPENROUTER_API_KEY = 'test'

// Stand-in for OpenRouter: text about cats and text about rockets point in different directions.
let failWith: string | null = null
let comparedThings: { name: string; paper?: number }[] | null = null
let qdrantIsDown = false
const realFetch = globalThis.fetch
let lastPrompt = ''
let lastNaming = ''
let quickReply = 'Cats sleep [1].'
let agentReply = 'Cats sleep [1]. Invented [9].'
let agentQuestion = ''
let agentRules = ''
let arxivPdf: Uint8Array<ArrayBuffer> | null = null
let route: object = { mode: 'agent' }
let graphCall: [string, object] = ['explore_graph', { topic: 'animals' }]
let placementFails = false
let webIsDown = false
const webSearches: string[] = []
let placedWith = ''
let completed: string | null = null
let searches: object[] = []
let plannedReply: object = {}
let lookUp = 'search'
let lastGapCheck = ''
let editReply: object = {}
let lastSplit = ''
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
  if (body.tools?.[0].type === 'openrouter:web_search') {
    webSearches.push(body.messages.at(-1).content)
    if (webIsDown) return Response.json({ error: { message: 'no web' } }, { status: 502 })
    const annotations = [{ type: 'url_citation', url_citation: { url: 'https://cats.example/', title: 'All about cats', content: 'Web text' } }]
    return Response.json({ choices: [{ message: { content: 'Kucing itu hewan [cats](https://cats.example/).', annotations } }], usage: { cost: 0.007 } })
  }
  if (body.tools) {
    const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2, cost: 0.001 }
    const last = body.messages.at(-1)
    lastPrompt = last.content
    agentQuestion = body.messages[1].content
    agentRules = body.messages[0].content
    const call = (id: string, name: string, args: object) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } })
    const searched = body.messages.filter((m: any) => m.role === 'tool').length
    const message = body.tools[0].function.name === 'search_arxiv'
      ? searched > 0 ? { role: 'assistant', content: '[1] Explains cats.' } : { role: 'assistant', content: null, tool_calls: [call('s', 'search_arxiv', { query: 'cats sleep' })] }
      : searched > 1
      ? { role: 'assistant', content: agentReply }
      : { role: 'assistant', content: null, tool_calls: [call('a', 'search_papers', { query: 'cats' }), call('b', ...graphCall)] }
    return Response.json({ id: 'x', object: 'chat.completion', model: 'm', choices: [{ index: 0, finish_reason: 'stop', message }], usage })
  }
  const system: string = body.messages[0].content
  if (/the keys "missing" and "question"/.test(system)) {
    const question = completed ?? body.messages[1].content.split('Last message: ')[1]
    return Response.json({ choices: [{ message: { content: JSON.stringify({ question }) } }], usage: { cost: 0.0002 } })
  }
  if (/"mode": /.test(system)) {
    return Response.json({ choices: [{ message: { content: JSON.stringify({ language: 'Indonesian', ...route }) } }], usage: { cost: 0.0005 } })
  }
  if (/^You decide how a question/.test(system)) return Response.json({ choices: [{ message: { content: JSON.stringify({ how: lookUp }) } }], usage: { cost: 0 } })
  if (/^You plan how a question/.test(system)) return Response.json({ choices: [{ message: { content: JSON.stringify({ language: 'English', ...plannedReply }) } }], usage: { cost: 0.0005 } })
  if (/^You decide whether one research paper/.test(system)) {
    return Response.json({ choices: [{ message: { content: JSON.stringify({ fits: /Cats like/.test(body.messages[1].content), sources: [1] }) } }], usage: { cost: 0.0001 } })
  }
  if (/^You check whether the sources/.test(system)) return Response.json({ choices: [{ message: { content: '{"missing": []}' } }], usage: { cost: 0.0001 } })
  if (/the key "searches"/.test(system)) {
    lastSplit = body.messages[1].content
    return Response.json({ choices: [{ message: { content: JSON.stringify({ searches }) } }], usage: { cost: 0.0005 } })
  }
  if (/Reply with only JSON: {"language"/.test(system)) {
    lastNaming = body.messages.at(-1).content
    return Response.json({ choices: [{ message: { content: '{"language": "English"}' } }], usage: { cost: 0.0001 } })
  }
  if (/^You read a request to compare/.test(system)) {
    const things = comparedThings ?? [...body.messages[1].content.matchAll(/^(\d+)\. /gm)].map(([, n]) => ({ name: Number(n) === 1 ? 'Cats' : 'Rockets', paper: Number(n) }))
    return Response.json({ choices: [{ message: { content: JSON.stringify({ things, aspect: null, language: 'English' }) } }], usage: { cost: 0.001 } })
  }
  if (/"aspects": \[/.test(system)) return Response.json({ choices: [{ message: { content: '{"aspects": [{"label": "Private aspect", "query": "what it does"}], "scores": false}' } }], usage: { cost: 0.001 } })
  if (/"cells": \[/.test(system)) {
    const texts = [...body.messages[1].content.matchAll(/<source [^>]*>\n(.*)\n/g)].map((m) => m[1] as string)
    const cells = ['Cats sleep long', 'Rockets fly far'].map((quote, i) => ({ thing: i + 1, text: 'Private note', quote, source: texts.findIndex((text) => text.includes(quote)) + 1 }))
    return Response.json({ choices: [{ message: { content: JSON.stringify({ cells }) } }], usage: { cost: 0.001 } })
  }
  if (/"topic": "token cost"/.test(system)) {
    return Response.json({ choices: [{ message: { content: JSON.stringify({ language: 'English', topic: null }) } }], usage: { cost: 0.001 } })
  }
  if (/"notes": \[\{"kind"/.test(system)) {
    const quote = body.messages[1].content.match(/<source [^>]*>\n(.*)\n/)[1]
    return Response.json({ choices: [{ message: { content: JSON.stringify({ notes: [{ kind: 1, text: 'Private note', quote, source: 1 }] }) } }], usage: { cost: 0.001 } })
  }
  if (/^You edit a part of a research text/.test(system)) return Response.json({ choices: [{ message: { content: JSON.stringify(editReply) } }], usage: { cost: 0.001 } })
  if (/"does_it"/.test(system)) {
    lastGapCheck = body.messages[1].content
    return Response.json({ choices: [{ message: { content: JSON.stringify({ work: [{ source: 1, does_it: true, what: 'Private work', quote: 'Rockets fly far', left: null }] }) } }], usage: { cost: 0.001 } })
  }
  if (/"points"|"gaps": \[/.test(system)) {
    return Response.json({ choices: [{ message: { content: JSON.stringify({ points: [{ text: 'Both differ', rows: [1] }], gaps: [{ title: 'Gap', text: 'Missing', query: 'fills it', notes: [1] }], ideas: [] }) } }], usage: { cost: 0.001 } })
  }
  if (/"parts": \[/.test(system)) {
    const [quote, method, name] = body.messages[1].content.match(/(\S+) is tried on (\S+)/) ?? []
    return Response.json({ choices: [{ message: { content: JSON.stringify({ method, datasets: quote ? [{ name, quote }] : [], parts: [] }) } }], usage: { cost: 0.0001 } })
  }
  const json = (value: object) => Response.json({ choices: [{ message: { content: JSON.stringify(value) } }], usage: { cost: 0.0001 } })
  const user: string = body.messages[1].content
  if (/"questions": \["/.test(system)) return json({ questions: ['How long?', 'How far?', 'How often?'] })
  if (/"answers": \[/.test(system)) {
    const [, text = ''] = user.match(/<source [^>]*>\n(.* for hours)\n/) ?? []
    return json({ answers: [1, 2, 3].map((question) => ({ question, claims: question === 1 ? [{ quote: text, claim: `Claimed: ${text}`, conditions: null }] : [] })) })
  }
  if (/"tested_on": /.test(system)) return json({ method: { text: 'Private method', quote: user.match(/<source [^>]*>\n(.* for hours)\n/)?.[1] }, tested_on: null, limitations: null })
  if (/"pairs": \[/.test(system)) return json({ themes: [{ title: 'Private theme', claims: [1, 2] }], pairs: [{ from: 1, to: 2 }] })
  if (/"same_change": /.test(system)) {
    const side = { change: 'time', effect: 'more', measured: true }
    return json({ checks: [{ pair: 1, first: side, second: side, same_change: true, same_effect: false, comparable: false, why: 'Private reason' }] })
  }
  if (/"sentences": \[/.test(system)) return json({ summary: [{ text: 'Private summary.', claims: [2] }], themes: [{ theme: 1, sentences: [{ text: 'Private text.', claims: [1, 2] }, { text: 'It is 99.', claims: [1] }] }] })
  if (/"entities": \[/.test(system)) {
    const passages = user.split('\n\n').slice(1).map((p) => p.replace(/^\[\d+\] /, ''))
    const uses = [...user.matchAll(/([\w-]+) uses ([\w-]+)/g)]
    const facts = passages.map((p) => p.match(/(\S+) scores ([\d.]+) on (\S+) against (\S+)/))
    return json({
      entities: [
        ...(facts.every(Boolean) ? [] : [{ name: 'Animals', kind: 'concept', description: 'Living things' }]),
        ...[...user.matchAll(/([A-Z][\w-]+(?: [A-Z][\w-]+)*) \(([A-Z]+)\)/g)].map(([name]) => ({ name, kind: 'method' })),
        ...uses.flatMap(([, ...names]) => names.map((name) => ({ name, kind: 'method' }))),
      ],
      relations: uses.map(([, source, target]) => ({ source, type: 'USES', target })),
      findings: passages.map((p, i) => {
        const [, subject, value, dataset, against] = facts[i] ?? []
        return subject
          ? { kind: 'result', claim: `Claim: ${p}`, passage: i + 1, subject, compared_with: [against], datasets: [dataset], metrics: [{ name: 'accuracy', value }] }
          : { claim: `Claim: ${p}`, passage: i + 1, subject: 'Animals' }
      }),
    })
  }
  if (/"checks": \[/.test(system)) {
    const items = [...user.matchAll(/Item (\d+)\nPassage: (.*)\nClaim: .*\nNoted: (.*)/g)]
    return json({ checks: items.map(([, item, passage, noted]) => ({ item, quote: /doubtful/.test(passage!) ? null : passage, ...JSON.parse(noted!) })) })
  }
  if (/"places": \[/.test(system)) {
    if (placementFails) return Response.json({ error: { message: 'no place' } }, { status: 402 })
    placedWith = user
    const items = [...user.matchAll(/^(\d+)\. (\S+)/gm)]
    return json({ places: items.map(([, item, name]) => ({ item, family: /RAG/.test(name!) ? 'Retrieval method' : null, task: 'Question answering' })) })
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
// A trace of an earlier test can still arrive after this, so traceOf also skips what started before it.
let tracesSince = 0
const forgetTraces = () => {
  traces.reset()
  tracesSince = Date.now()
}
const traceOf = async (root: string) => {
  for (let i = 0; i < 100; i++) {
    const spans = traces.getFinishedSpans()
    const top = spans.findLast((s) => s.name === root && s.startTime[0] * 1000 + s.startTime[1] / 1e6 >= tracesSince)
    if (top) {
      const all = spans.filter((s) => s.spanContext().traceId === top.spanContext().traceId)
      const read = (s: (typeof all)[number], key: string) => s.attributes[`langfuse.observation.${key}`] as string | undefined
      const parent = (s: (typeof all)[number]) => all.find((p) => p.spanContext().spanId === s.parentSpanContext?.spanId)?.name
      // Children end first, so a trace without the parent of one of them is still arriving.
      const complete = all.every((s) => !s.parentSpanContext || parent(s))
      if (complete) return { all, top, read, tree: all.map((s) => [s.name, read(s, 'type'), parent(s)]), sent: JSON.stringify(all.map((s) => [s.name, s.attributes, s.status])) }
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

  forgetTraces()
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
  expect((await open(encodeURIComponent(`../${env.s3.bucket}/${body.paper_uid}`))).status).toBe(404)

  // From before S3: the file is only in the old folder. Deleting the paper removes both.
  const files = new Bun.S3Client(env.s3)
  await files.delete(`${body.paper_uid}.pdf`)
  expect((await open(body.paper_uid)).status).toBe(404)
  // A BunFile remembers whether the file was there, so each look needs a new one.
  const old = () => Bun.file(`${env.uploadDir}/${body.paper_uid}.pdf`)
  await old().write(pdf)
  expect([await copyOldFiles([body.paper_uid, 'paper_missing']), await copyOldFiles([body.paper_uid])]).toEqual([1, 0])
  expect(await (await open(body.paper_uid)).bytes()).toEqual(pdf)
  expect(await old().exists()).toBe(true)
  await call('DELETE', `/api/papers/${body.paper_uid}`)
  expect([await readFile(body.paper_uid), await old().exists()]).toEqual([null, false])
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

const inLibrary = async (name: string, ...documents: string[][]) => {
  const library = (await call('POST', '/api/libraries', { name })).body.library_uid as string
  const uids: string[] = []
  for (const pages of documents) {
    const { body } = await upload(makePdf(pages), library)
    expect((await settled(body.paper_uid)).status).toBe('indexed')
    uids.push(body.paper_uid)
  }
  return { library, uids, remove: () => call('DELETE', `/api/libraries/${library}`) }
}
const graphOf = async (library: string) => (await call('GET', `/api/graph?library_uid=${library}`)).body as {
  nodes: { id: string; label: string; properties: any }[]
  edges: { source: string; target: string; type: string }[]
}
/** Lets the agent call one graph tool, and returns what the model was told and what the answer could cite. */
const useGraphTool = async (tool: string, args: object, library: string) => {
  graphCall = [tool, args]
  try {
    const events = await askAgent('cats?', library)
    return { told: lastPrompt, answer: events.at(-1), result: events.find((e) => e.results?.some((r: any) => r.id === 'b')).results.find((r: any) => r.id === 'b') }
  } finally {
    graphCall = ['explore_graph', { topic: 'animals' }]
  }
}

test('stores a finding as a fact, with its own evidence, dataset, comparison and metric', async () => {
  const { library, remove } = await inLibrary('Facts', ['Self-RAG scores 54.9 on PopQA against GPT-4', 'Self-RAG scores 72.4 on PubHealth against Alpaca'])
  const { nodes, edges } = await graphOf(library)
  const finding = nodes.find((n) => n.label === 'Finding' && n.properties.claim.includes('PopQA'))!
  const linked = (type: string) => edges.filter((e) => e.source === finding.id && e.type === type).map((e) => nodes.find((n) => n.id === e.target)!.properties)
  expect(finding.properties.kind).toBe('result')
  expect(linked('ABOUT')).toEqual([expect.objectContaining({ name: 'Self-RAG', kind: 'method' })])
  expect(linked('COMPARED_TO').map((n) => n.name)).toEqual(['GPT-4'])
  expect(linked('TESTED_ON')).toEqual([expect.objectContaining({ name: 'PopQA', kind: 'dataset' })])
  expect(linked('EVIDENCED_BY')).toEqual([expect.objectContaining({ page: 1 })])
  expect(linked('REPORTS_METRIC')).toEqual([expect.objectContaining({ name: 'accuracy', value: '54.9' })])
  const between = edges.filter((e) => e.source.startsWith('entity:')).map((e) => [e.source, e.type, e.target])
  expect(between).toContainEqual(['entity:selfrag', 'EVALUATED_ON', 'entity:popqa'])
  expect(between).toContainEqual(['entity:selfrag', 'IS_A', 'entity:retrievalmethod'])
  expect(between).toContainEqual(['entity:selfrag', 'SOLVES', 'entity:questionanswering'])
  await remove()
  expect((await graphOf('lib_default')).nodes.map((n) => n.label).sort()).toEqual(['Entity', 'Evidence', 'Evidence', 'Finding', 'Finding', 'Paper'])
})

test('a finding that its passage does not support is not stored', async () => {
  const { library, remove } = await inLibrary('Doubts', ['Cats purr', 'A doubtful sentence'])
  expect((await graphOf(library)).nodes.filter((n) => n.label === 'Finding').map((n) => n.properties.claim)).toEqual(['Claim: Cats purr'])
  await remove()
})

test('a later paper sees the families of its own library, and an abbreviation it explains joins what was stored apart', async () => {
  const { library, remove } = await inLibrary('Names', ['RAG scores 40.3 on PopQA against GPT-4'])
  expect(placedWith).not.toContain('- Retrieval method')
  const form = await upload(makePdf(['Retrieval-Augmented Generation (RAG) is old. RAG scores 41.5 on TriviaQA against Alpaca']), library)
  await settled(form.body.paper_uid)
  expect(placedWith).toContain('- Retrieval method')
  const { nodes, edges } = await graphOf(library)
  const rag = nodes.filter((n) => n.label === 'Entity' && /RAG|Retrieval-Aug/.test(n.properties.name))
  expect(rag).toHaveLength(1)
  expect(edges.filter((e) => e.type === 'ABOUT' && e.target === rag[0]!.id)).toHaveLength(2)

  const other = await inLibrary('Elsewhere', ['Self-RAG scores 1.5 on PopQA against GPT-4'])
  expect(placedWith).not.toContain('- Retrieval method')
  await other.remove()
  await remove()
})

test('entities that turn out to be one are joined, with everything linked to them', async () => {
  const { library, remove } = await inLibrary('Joined', ['RAG scores 40.3 on PopQA against GPT-4'], ['Retrieval-Augmented-Generation scores 41.5 on PopQA against GPT-4'],
    ['Retrieval-Augmented Generation (RAG) is old. RAG scores 42.5 on PopQA against GPT-4'])
  const { nodes, edges } = await graphOf(library)
  const rag = nodes.filter((n) => n.label === 'Entity' && /RAG|Retrieval-Aug/.test(n.properties.name))
  expect(rag).toHaveLength(1)
  expect(edges.filter((e) => e.type === 'ABOUT' && e.target === rag[0]!.id)).toHaveLength(3)
  expect(edges.filter((e) => e.type === 'IS_A' && e.source === rag[0]!.id)).toHaveLength(1)
  await remove()
})

test('a paper whose methods could not be placed fails visibly and leaves nothing behind', async () => {
  placementFails = true
  try {
    const { body } = await upload(makePdf(['Self-RAG scores 54.9 on PopQA against GPT-4']))
    expect(await settled(body.paper_uid)).toMatchObject({ status: 'failed', error_message: expect.stringContaining('no place') })
    expect((await call('GET', `/api/graph?paper_uid=${body.paper_uid}`)).body.nodes).toEqual([])
    await call('DELETE', `/api/papers/${body.paper_uid}`)
  } finally {
    placementFails = false
  }
  // The next paper is not held up by the failed one.
  await (await inLibrary('After', ['Self-RAG scores 54.9 on PopQA against GPT-4'])).remove()
})

test('Quick answers without the graph, and the agent follows it to another paper of the library', async () => {
  const { library, uids, remove } = await inLibrary('Linked', Array.from({ length: 5 }, (_, i) => `Cats number ${i}`), ['Rockets fly far'])
  const quick = await call('POST', '/api/chat/message', { message: 'cats?', library_uid: library })
  expect(quick.body.citations).toHaveLength(5)
  expect(quick.body.citations.some((c: any) => c.via)).toBe(false)

  forgetTraces()
  const [, first] = await askAgent('cats?', library)
  expect(first.results[0].found).toBe(6)
  const { sent, tree } = await traceOf('run-research-agent')
  expect(tree).toContainEqual(['follow-graph', 'retriever', 'search_papers'])
  expect(sent).not.toContain('Cats number 3')
  expect(uids).toHaveLength(2)
  await remove()
})

test('the agent also follows two methods of one family, but never into another library', async () => {
  const hidden = await inLibrary('Hidden', ['Fancy-RAG scores 99.9 on SecretQA against Alpaca'])
  const { library, remove } = await inLibrary('Family', ['Cat-RAG scores 54.9 on PopQA against GPT-4', 'Cats 1', 'Cats 2', 'Cats 3', 'Cats 4'], ['Rocket-RAG scores 72.4 on PubHealth against Alpaca'])
  const [, first] = await askAgent('cats?', library)
  expect(first.results[0].found).toBe(6)
  await remove()
  await hidden.remove()
})

test('query_facts finds facts by method, comparison, dataset and metric across papers', async () => {
  const hidden = await inLibrary('Hidden facts', ['Fancy-RAG scores 99.9 on PopQA against GPT-4'])
  const { library, remove } = await inLibrary('Queries',
    ['Self-RAG scores 54.9 on PopQA against GPT-4', 'Self-RAG scores 72.4 on PubHealth against Alpaca'],
    ['Corrective-RAG scores 59.8 on PopQA against Self-RAG'])
  const ask = (args: object) => useGraphTool('query_facts', args, library)

  forgetTraces()
  const onPopQA = await ask({ dataset: 'pop-qa' })
  const { sent, tree } = await traceOf('run-research-agent')
  expect(tree).toContainEqual(['query_facts', 'tool', 'run-research-agent'])
  expect(sent).not.toContain('Claim: ')
  expect(onPopQA.result).toMatchObject({ found: 2 })
  expect(onPopQA.told).toContain('accuracy = 54.9')
  expect(onPopQA.told).toContain('accuracy = 59.8')
  expect(onPopQA.told).not.toContain('99.9')
  expect((await ask({ subject: 'Self-RAG', dataset: 'PubHealth' })).result.found).toBe(1)
  // Either side of a comparison can be named first, and a family stands for its members.
  expect((await ask({ subject: 'Self-RAG', compared_with: 'Corrective-RAG' })).result.found).toBe(1)
  expect((await ask({ subject: 'Retrieval method', metric: 'accuracy' })).result.found).toBe(3)
  const unknown = await ask({ subject: 'Unicorns' })
  expect(unknown.result.found).toBe(0)
  expect(unknown.told).toContain('PopQA')
  expect(unknown.told).not.toContain('Fancy')
  const nothing = await ask({})
  expect(nothing.result.error).toContain('Invalid arguments')
  await remove()
  await hidden.remove()
})

test('explore_graph covers the members of a family', async () => {
  const { library, remove } = await inLibrary('Explore', ['Self-RAG scores 54.9 on PopQA against GPT-4'], ['Corrective-RAG scores 59.8 on PopQA against Self-RAG'])
  expect((await useGraphTool('explore_graph', { topic: 'retrieval methods' }, library)).result.found).toBe(2)
  await remove()
})

test('a question about two papers is searched in each of them, and never outside the library', async () => {
  const hidden = await inLibrary('Hidden part', ['Secret cats'])
  const { library, uids, remove } = await inLibrary('Parts', ['Cats sleep in Alpha', 'Cats run in Alpha'], ['Cats sleep in Beta'])
  searches = [{ query: 'cats in the first', paper: 1 }, { query: 'cats in the second', paper: 2 }]
  try {
    forgetTraces()
    const { body } = await call('POST', '/api/chat/message', { message: 'What do cats do in both?', library_uid: library })
    expect(body.citations.map((c: any) => c.text).sort()).toEqual(['Cats run in Alpha', 'Cats sleep in Alpha', 'Cats sleep in Beta'])
    expect(lastSplit.match(/^\d+\. /gm)).toHaveLength(uids.length)
    const { tree, sent } = await traceOf('answer-question')
    expect(tree).toContainEqual(['split-question', 'generation', 'retrieve-passages'])
    expect(tree.filter(([name]) => name === 'embed-texts')).toHaveLength(3)
    expect(sent).not.toContain('Cats run in Alpha') // Page 2, because the first line of a paper is its title.
    expect(JSON.stringify(body)).not.toContain('Secret')

    lastSplit = ''
    await call('POST', '/api/chat/message', { message: 'What do cats do?', library_uid: library, paper_uid: uids[0] })
    expect(lastSplit).toBe('') // One paper has nothing to split.
  } finally {
    searches = []
    await remove()
    await hidden.remove()
  }
})

test('with the graph switched off, a paper is indexed and answered without it, and the notes stay', async () => {
  env.useGraph = false
  try {
    forgetTraces()
    const { body } = await upload(makePdf(['Rockets fly to orbit', 'Cats sleep all day']))
    expect(await settled(body.paper_uid)).toMatchObject({ status: 'indexed', total_chunks: 2, total_entities: 0 })
    expect((await traceOf('index-paper')).tree.map(([name]) => name)).not.toContain('extract-findings')

    const { createTools } = await import('../src/tools')
    expect(createTools({ libraryUid: 'lib_default' }).map((t) => t.name)).toEqual(['search_papers', 'read_section', 'recall_memory'])
    const answer = await call('POST', '/api/chat/message', { message: 'What do cats do?', library_uid: 'lib_default' })
    expect(answer.body.content).toBe('Cats sleep [1].')
    expect(answer.body.subgraph).toEqual({ nodes: [], edges: [] })
    await call('DELETE', `/api/papers/${body.paper_uid}`)
  } finally {
    env.useGraph = true
  }
})

test('an agent without the graph gets no graph tools', async () => {
  const { createTools } = await import('../src/tools')
  const names = (graph: boolean) => createTools({}, { graph }).map((t) => t.name)
  expect(names(false)).toEqual(['search_papers', 'read_section'])
  expect(names(true)).toEqual(expect.arrayContaining(['explore_graph', 'follow_links', 'query_facts']))
})

test('follow_links shows what is connected to a name, each with a passage that names it', async () => {
  const hidden = await inLibrary('Hidden links', ['Secret uses BM25'])
  const { library, remove } = await inLibrary('Links',
    ['Rockets fly', 'Reader-RAG uses BM25', 'Reader-RAG scores 54.9 on PopQA against GPT-4'],
    ['Searcher uses BM25', 'Others made BeirQA before Searcher', 'Searcher is tried on BeirQA'])
  const ask = (args: object) => useGraphTool('follow_links', args, library)

  forgetTraces()
  const users = await ask({ name: 'bm-25', relation: 'USES' })
  const { sent, tree } = await traceOf('run-research-agent')
  expect(tree).toContainEqual(['follow_links', 'tool', 'run-research-agent'])
  expect(sent).not.toContain('Reader-RAG')
  expect(users.result.found).toBe(2)
  expect(users.told).toMatch(/Reader-RAG uses BM25 \(.*, page 2\)/)
  expect(users.told).toMatch(/Searcher uses BM25 \(.*, page 1\)/)
  expect(users.told).not.toContain('Secret')

  const tested = await ask({ name: 'Reader-RAG', relation: 'EVALUATED_ON' })
  expect(tested.told).toMatch(/Reader-RAG evaluated on PopQA \(.*, page 3\)/)
  expect(tested.told).not.toContain('BM25')
  const all = await ask({ name: 'Reader-RAG' })
  expect(all.told).toContain('Reader-RAG uses BM25')
  expect(all.told).toContain('Reader-RAG compared with GPT-4')

  const listed = await ask({ name: 'BeirQA' })
  expect(listed.told).toMatch(/Searcher evaluated on BeirQA \(.*, page 3\)/)

  expect((await ask({ name: 'BM25', relation: 'EXTENDS' })).result.found).toBe(0)
  const unknown = await ask({ name: 'Unicorns' })
  expect(unknown.result.found).toBe(0)
  expect(unknown.told).toContain('PopQA')
  expect((await ask({ name: 'BM25', relation: 'DELETES' })).result.error).toContain('Invalid arguments')
  await remove()
  await hidden.remove()
})

test('the graph of an older version is reported, not searched, and can still be deleted', async () => {
  const { library, uids, remove } = await inLibrary('Old', ['Cats nap'])
  const driver = neo4j.driver(env.neo4jUrl, neo4j.auth.basic(env.neo4jUser, env.neo4jPassword))
  const count = async () => (await driver.executeQuery('MATCH (n:Concept|Dataset) RETURN count(n) AS n')).records[0]!.get('n').toNumber()
  await driver.executeQuery(
    `MATCH (p:Paper {uid: $uid})-[:FINDS]->(f:Finding)
     CREATE (p)-[:PROPOSES]->(c:Concept {key: 'napping', name: 'Napping'}), (f)-[:ABOUT]->(c), (p)-[:EVALUATES_ON]->(:Dataset {key: 'beds', name: 'Beds'})`, { uid: uids[0] })
  expect(await countOutdatedPapers()).toBe(1)
  expect((await useGraphTool('explore_graph', { topic: 'napping' }, library)).result.found).toBe(0)
  await remove()
  expect([await count(), await countOutdatedPapers()]).toEqual([0, 0])
  await driver.close()
})

test('reads more passages than it shows, and the reranker picks the ones it shows', async () => {
  const library = (await call('POST', '/api/libraries', { name: 'Many' })).body.library_uid
  await settled((await upload(makePdf([...Array.from({ length: 8 }, (_, i) => `Cats number ${i}`), 'The best rockets']), library)).body.paper_uid)
  forgetTraces()
  const answer = await call('POST', '/api/chat/message', { message: 'cats?', library_uid: library })
  // The vector search alone puts the passage about rockets last of nine.
  expect(answer.body.citations[0].text).toBe('The best rockets')
  const { all, read, tree, sent } = await traceOf('answer-question')
  expect(tree).toContainEqual(['rerank-passages', 'generation', 'retrieve-passages'])
  expect(JSON.parse(read(all.find((s) => s.name === 'rerank-passages')!, 'cost_details')!)).toEqual({ total: 0.0003 })
  expect(sent).not.toContain('The best rockets')

  const [, results] = await askAgent('cats?', library)
  // Five from the search, and three more that the graph links to them.
  expect(results.results[0].found).toBe(8)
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

  expect(await readFile(body.paper_uid)).not.toBeNull()
  expect((await call('DELETE', `/api/libraries/${library.library_uid}`)).body.deleted_papers).toBe(1)
  expect(await readFile(body.paper_uid)).toBeNull()
  expect((await call('GET', '/api/papers')).body).toHaveLength(1)
})

const askAgent = async (message: string, library = 'lib_default', chat_uid?: string) => {
  const response = await app.handle(new Request('http://localhost/api/chat/agent', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message, library_uid: library, chat_uid, fresh: true }),
  }))
  return (await response.text()).trim().split('\n').map((line) => JSON.parse(line))
}

test('the agent streams its steps and cites only sources it found in the library', async () => {
  const other = (await call('POST', '/api/libraries', { name: 'Private' })).body.library_uid
  const hidden = await upload(makePdf(['Secret cats']), other)
  await settled(hidden.body.paper_uid)

  forgetTraces()
  const [first, firstResults, calls, results, answer] = await askAgent('What do cats do?')
  expect(first.calls.map((c: any) => [c.tool, c.input])).toEqual([['search_papers', 'What do cats do?']])
  expect(firstResults.results.map((r: any) => [r.found, r.added])).toEqual([[2, 2]])
  expect(calls.calls.map((c: any) => [c.tool, c.input])).toEqual([['search_papers', 'cats'], ['explore_graph', 'animals']])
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
  expect(toolMessages.map((m: any) => m.tool_call_id)).toEqual(['first-0', 'a', 'b'])
  expect(sent).not.toContain('Cats sleep all day')
  expect(sent).toContain('[text not sent]')
  expect(sent).toContain('Findings in these passages: [not sent]')
})

test('the agent knows when the chat is focused on one paper', async () => {
  const [paper] = (await call('GET', '/api/papers')).body
  const ask = async (paper_uid?: string) => {
    const response = await app.handle(new Request('http://localhost/api/chat/agent', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: 'What do cats do?', library_uid: 'lib_default', paper_uid, fresh: true }),
    }))
    await response.text()
    return agentRules
  }
  expect(await ask(paper.paper_uid)).toContain('"All papers"')
  expect(await ask()).not.toContain('"All papers"')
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

test('completes a follow-up from the chat in every mode, shows it, and saves what the user typed', async () => {
  const library = (await call('POST', '/api/libraries', { name: 'Memory' })).body.library_uid
  await settled((await upload(makePdf(['Cats like boxes']), library)).body.paper_uid)
  const post = (path: string, message: string, chat_uid?: string, library_uid = library) =>
    app.handle(new Request(`http://localhost/api/chat/${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message, library_uid, chat_uid, fresh: true }),
    }))
  const ask = async (...args: Parameters<typeof post>) => (await (await post(...args)).text()).trim().split('\n').map((line) => JSON.parse(line))
  const shown = [
    { type: 'calls', calls: [{ id: 'chat', tool: 'read_chat', input: 'What do cats like?' }] },
    { type: 'results', results: [{ id: 'chat', found: 1, added: 1 }] },
  ]

  completed = 'What do cats like?'
  route = { mode: 'agent' }
  const first = await ask('auto', 'Tell me about cats')
  const chat: string = first.at(-1).chat_uid
  expect(first[0].calls[0].tool).toBe('choose_mode')

  forgetTraces()
  const auto = await ask('auto', 'and what do they like?', chat)
  expect(auto.slice(0, 2)).toEqual(shown)
  expect(auto[2].calls[0].tool).toBe('choose_mode')
  expect(auto.at(-1).cost - first.at(-1).cost).toBeCloseTo(0.0002)
  expect(agentQuestion).toContain('What do cats like?')
  expect((await traceOf('complete-question')).sent).not.toContain('Tell me about cats')
  expect((await ask('agent', 'and that?', chat)).slice(0, 2)).toEqual(shown)
  expect((await ask('literature', 'papers on that?', chat)).slice(0, 2)).toEqual(shown)
  const quick = await (await post('message', 'and?', chat)).json() as any
  expect(quick.steps).toEqual([{ ...shown[0]!.calls![0], found: 1, added: 1 }])

  const { body: saved } = await call('GET', `/api/chats/${chat}`)
  expect(saved.messages.filter((m: any) => m.role === 'user').map((m: any) => m.content))
    .toEqual(['Tell me about cats', 'and what do they like?', 'and that?', 'papers on that?', 'and?'])
  expect(saved.messages[3].steps[0]).toMatchObject({ tool: 'read_chat', input: 'What do cats like?' })

  // The web gets a completed question, but not one that holds words from the papers. A chat of another library is not read.
  agentReply = 'Not here.\nNOT_IN_LIBRARY'
  completed = 'Who sells cats?'
  expect((await ask('auto', 'who sells them?', chat)).at(-1)).toMatchObject({ kind: 'web' })
  expect(webSearches.at(-1)).toBe('Who sells cats?')
  completed = 'Who can sleep?'
  expect((await ask('auto', 'who can?', chat)).at(-1)).toMatchObject({ content: 'Not here.', missing: true })
  agentReply = 'Cats sleep [1].'
  expect((await ask('auto', 'and that?', chat, 'lib_default'))[0].calls[0].tool).toBe('choose_mode')
  completed = null
  await call('DELETE', `/api/libraries/${library}`)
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

  forgetTraces()
  const events = await read(await send('compare', uids))
  const answer = events.at(-1)
  expect(answer).toMatchObject({ type: 'answer', cost: 0.004 })
  expect(answer.content).toContain('| **Private aspect** | Private note [1] | Private note [2] |')
  expect(answer.content).toStartWith('- Both differ')
  expect(answer.citations.map((c: any) => [c.number, c.paper_uid, c.text])).toEqual([[1, uids[0], 'Cats sleep long'], [2, uids[1], 'Rockets fly far']])
  expect(answer.subgraph.nodes.length).toBeGreaterThan(0)
  const { body: chat } = await call('GET', `/api/chats/${answer.chat_uid}`)
  expect(chat.messages[1].content).toBe(answer.content)
  expect(chat.messages[1].steps.map((s: any) => [s.tool, s.found])).toEqual([['locate_names', 2], ['choose_aspects', 1], ['fill_row', 2], ['combine_notes', 1]])

  const { tree, sent } = await traceOf('run-compare-task')
  for (const name of ['read-request', 'choose-aspects', 'fill-row', 'conclude']) expect(tree).toContainEqual([name, 'generation', 'run-compare-task'])
  for (const text of ['Private note', 'Private aspect', 'Both differ', 'Hidden body text']) expect(sent).not.toContain(text)

  // The paper that fills the gap was not picked, but it is in the library.
  forgetTraces()
  const gaps = (await read(await send('gaps', [uids[0]!]))).at(-1)
  expect(gaps.content).toMatch(/Already done[^]*\*\*Gap\.\*\* Missing \[1\]\n {2}- .*: Private work\. \[2\]/)
  expect(gaps.citations.map((c: any) => c.paper_uid)).toEqual(uids)
  expect(lastGapCheck).not.toContain('Cats sleep long')
  const gapsTrace = await traceOf('run-gaps-task')
  for (const name of ['read-paper', 'combine-notes', 'check-gap']) expect(gapsTrace.tree).toContainEqual([name, 'generation', 'run-gaps-task'])
  for (const text of ['Private note', 'Private work', 'Hidden body text']) expect(gapsTrace.sent).not.toContain(text)
  expect((await send('compare', [uids[0]!])).status).toBe(400)
  expect((await send('compare', [uids[0]!, uids[0]!])).status).toBe(400)
  const [other] = (await call('GET', '/api/papers?library_uid=lib_default')).body
  expect((await send('compare', [uids[0]!, other.paper_uid])).status).toBe(400)

  // Without picked papers the message names what to compare, and one paper can hold both.
  comparedThings = [{ name: 'Cats' }, { name: 'Rockets' }]
  expect((await read(await send('compare', []))).at(-1).content).toContain('| **Private aspect** | Private note [1] | Private note [2] |')
  comparedThings = [{ name: 'Cats' }, { name: 'Mamba' }]
  expect((await read(await send('compare', []))).at(-1)).toMatchObject({ content: 'Not compared: no paper in this project names Mamba.', missing: true, citations: [] })
  comparedThings = null
  expect((await send('gaps', [])).status).toBe(400)

  failWith = 'no credits'
  expect((await read(await send('compare', uids))).at(-1)).toMatchObject({ type: 'error', detail: expect.stringContaining('no credits') })
  failWith = null
  await call('DELETE', `/api/libraries/${library}`)
})

test('keeps a comparison as a file that the user can change, and shows what was written by hand', async () => {
  const { library, uids, remove } = await inLibrary('Files', ['Cats sleep long'], ['Rockets fly far'])
  const task = async (name: string) => {
    const response = await app.handle(new Request('http://localhost/api/chat/task', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ task: name, message: 'Compare them', library_uid: library, paper_uids: name === 'gaps' ? [uids[0]] : uids }),
    }))
    return JSON.parse((await response.text()).trim().split('\n').at(-1)!)
  }
  const answer = await task('compare')
  expect(answer.task).toBe('compare')
  // It is a file already, so saving it again makes no second one.
  expect((await call('GET', `/api/files/${answer.file_uid}`)).body).toMatchObject({ kind: 'compare', content: answer.content })
  expect((await call('GET', `/api/chats/${answer.chat_uid}`)).body.messages[1].file_uid).toBe(answer.file_uid)
  const save = (a: any) => call('POST', '/api/files', { chat_uid: a.chat_uid, created_at: a.created_at })
  const { status, body: file } = await save(answer)
  expect(status).toBe(200)
  expect(file.file_uid).toBe(answer.file_uid)
  expect(file).toMatchObject({ kind: 'compare', title: 'Compare them', library_uid: library, content: answer.content, version: 1, review: null, suggestion: null })
  expect(file.citations).toEqual(answer.citations)
  expect(file.blocks.map((b: any) => b.by_hand)).toEqual([false, false])
  expect((await save(await task('gaps'))).body).toMatchObject({ kind: 'gaps' })

  // Only a saved answer of Compare or Gaps becomes a file, never text from the request.
  const plain = (await call('POST', '/api/chat/message', { message: 'cats?', library_uid: library })).body
  expect((await save(plain)).status).toBe(400)
  expect((await save({ ...answer, created_at: new Date(0).toISOString() })).status).toBe(404)

  const edit = (body: object) => call('PUT', `/api/files/${file.file_uid}`, body)
  const edited = (await edit({ version: 1, title: ' My table ', content: `${file.content}\n\nI trust the cats [1].` })).body
  expect(edited).toMatchObject({ title: 'My table', version: 2 })
  expect(edited.blocks.map((b: any) => b.by_hand)).toEqual([false, false, true])
  expect((await edit({ version: 1, content: 'An older window' })).status).toBe(409)
  expect((await edit({ version: 2, title: ' ' })).status).toBe(400)
  expect((await edit({ version: 2, content: ' ' })).status).toBe(400)

  // The file keeps its sources when the chat and a paper are gone.
  await call('DELETE', `/api/chats/${answer.chat_uid}`)
  await call('DELETE', `/api/papers/${uids[1]}`)
  expect((await call('GET', `/api/files/${file.file_uid}`)).body).toEqual(edited)
  const list = (await call('GET', `/api/files?library_uid=${library}`)).body
  expect(list.map((f: any) => [f.kind, f.title])).toEqual([['compare', 'My table'], ['gaps', 'Compare them']])

  expect((await call('DELETE', `/api/files/${file.file_uid}`)).status).toBe(200)
  expect((await call('GET', `/api/files/${file.file_uid}`)).status).toBe(404)
  expect((await edit({ version: 2, title: 'Gone' })).status).toBe(404)
  await remove()
  expect((await call('GET', `/api/files/${list[1].file_uid}`)).status).toBe(404)
})

test('writes a review as a file, puts saved comparisons in it, and sends none of it to Langfuse', async () => {
  const { library, uids, remove } = await inLibrary('Reviews', ['Cats sleep for hours', 'Cats sleep long'], ['Rockets fly for hours', 'Rockets fly far'])
  const post = async (path: string, body: object) => {
    const response = await app.handle(new Request(`http://localhost${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ library_uid: library, paper_uids: uids, ...body }) }))
    return { status: response.status, events: (await response.text()).trim().split('\n').map((line) => JSON.parse(line)) }
  }
  const write = (body: object = {}) => post('/api/files/review', { topic: 'time', ...body })

  const compared = (await post('/api/chat/task', { task: 'compare', message: 'Compare them' })).events.at(-1)
  const saved = (await call('POST', '/api/files', { chat_uid: compared.chat_uid, created_at: compared.created_at })).body
  await call('PUT', `/api/files/${saved.file_uid}`, { version: 1, content: `${saved.content}\n\nMy own view [2].` })

  forgetTraces()
  const { events } = await write({ topic: ' time ', file_uids: [saved.file_uid] })
  expect(events.filter((e) => e.type === 'calls').flatMap((e) => e.calls.map((c: any) => c.tool))).toEqual(['plan_questions', 'read_for_review', 'read_for_review', 'link_claims', 'write_review'])
  const shown = events.at(-1)
  expect(shown).toMatchObject({ type: 'answer', kind: 'review', content: 'Private summary. [1]', citations: [{ number: 1, text: 'Rockets fly for hours' }] })
  const chat = (await call('GET', `/api/chats/${shown.chat_uid}`)).body
  expect(chat.messages).toMatchObject([{ role: 'user', content: 'time' }, { kind: 'review', file_uid: shown.file_uid }])
  const file = (await call('GET', `/api/files/${shown.file_uid}`)).body
  expect(file).toMatchObject({ kind: 'review', title: 'time', library_uid: library, version: 1 })
  expect(file.content).toStartWith('## In short\n\nPrivate summary. [1]\n\n## Papers side by side\n\n| Paper | Method | Tested on | Result on this topic | Limitations |\n')
  expect(file.content).toContain('| Private method [2] | Not stated | Claimed: Cats sleep for hours [2] | Not stated |')
  expect(file.content).toContain('\n\n## Private theme\n\nPrivate text. [1][2]\n\n## Comparison: Compare them\n\n')
  expect(file.review).toMatchObject({
    themes: [{ title: 'Private theme', claims: [1, 2] }], failed: [], silent: [],
    links: [{ from: 1, to: 2, kind: 'conditions', why: 'Private reason' }],
    dropped: { claims: 0, links: 0, sentences: 1 },
  })
  expect(file.review.claims.map((c: any) => [c.paper_uid, c.source, c.quote])).toEqual([[uids[0], 2, 'Cats sleep for hours'], [uids[1], 1, 'Rockets fly for hours']])

  // The comparison counts its sources from 1 too, so its numbers change, and each still leads to its own passage.
  expect(file.citations.map((c: any) => [c.number, c.text])).toEqual([[1, 'Rockets fly for hours'], [2, 'Cats sleep for hours'], [3, 'Cats sleep long'], [4, 'Rockets fly far']])
  expect(file.content).toContain('| **Private aspect** | Private note [3] | Private note [4] |')
  expect(file.blocks.filter((b: any) => b.by_hand).map((b: any) => b.text)).toEqual(['My own view [4].'])

  const { tree, sent } = await traceOf('write-literature-review')
  expect(tree.filter(([name]) => name === 'read-for-review')).toHaveLength(4)
  expect(tree).toContainEqual(['write-review', 'generation', 'write-literature-review'])
  for (const text of ['Private', 'Claimed', 'My own view']) expect(sent).not.toContain(text)

  expect((await write({ topic: '  ' })).status).toBe(400)
  expect((await write({ paper_uids: [uids[0]] })).status).toBe(400)
  expect((await write({ file_uids: [file.file_uid] })).status).toBe(400)
  const other = (await call('POST', '/api/libraries', { name: 'Other files' })).body.library_uid
  expect((await write({ library_uid: other, file_uids: [saved.file_uid] })).status).toBe(400)
  await call('DELETE', `/api/libraries/${other}`)
  failWith = 'no credits'
  expect((await write()).events.at(-1)).toMatchObject({ type: 'error', detail: expect.stringContaining('no credits') })
  failWith = null
  expect((await call('GET', `/api/files?library_uid=${library}`)).body).toHaveLength(2)
  await remove()
})

test('an edit by the AI waits for the user, and the text of the file never goes to Langfuse', async () => {
  const { library, uids, remove } = await inLibrary('Edits', ['Cats sleep long'], ['Rockets fly far'])
  const post = async (path: string, body: object) => {
    const response = await app.handle(new Request(`http://localhost${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))
    return { status: response.status, last: JSON.parse((await response.text()).trim().split('\n').at(-1)!) }
  }
  const { last: answer } = await post('/api/chat/task', { task: 'compare', message: 'Compare them', library_uid: library, paper_uids: uids })
  const { body: file } = await call('POST', '/api/files', { chat_uid: answer.chat_uid, created_at: answer.created_at })
  const path = `/api/files/${file.file_uid}`
  const suggest = (body: object = {}) => post(`${path}/suggest`, { version: 1, from: 0, to: 0, instruction: 'Secret wish', ...body })
  expect(file.blocks[0].text).toBe('- Both differ')

  forgetTraces()
  editReply = { blocks: [{ type: 'paragraph', sentences: [{ text: 'Private edit.', sources: [1] }] }] }
  const { last } = await suggest()
  expect(last).toMatchObject({ type: 'file', file: { version: 1, content: file.content, suggestion: { from: 0, to: 0, instruction: 'Secret wish', before: '- Both differ', after: 'Private edit. [1]' } } })
  const { tree, sent } = await traceOf('edit-file')
  expect(tree).toContainEqual(['write-edit', 'generation', 'edit-file'])
  for (const text of ['Private edit', 'Secret wish', 'Both differ', 'Cats sleep long']) expect(sent).not.toContain(text)

  // Refused: nothing changed. A suggestion that is gone cannot be accepted.
  const first = last.file.suggestion.uid
  expect((await call('DELETE', `${path}/suggestion/${first}`)).body).toMatchObject({ content: file.content, version: 1, suggestion: null })
  expect((await call('POST', `${path}/suggestion/${first}/accept`)).status).toBe(409)

  const second = (await suggest()).last.file.suggestion.uid
  const { body: accepted } = await call('POST', `${path}/suggestion/${second}/accept`)
  expect(accepted).toMatchObject({ version: 2, suggestion: null, content: file.content.replace('- Both differ', 'Private edit. [1]') })
  expect(accepted.blocks.map((b: any) => b.by_hand)).toEqual([false, false])

  // The text it was made for is gone after a change by hand.
  const third = (await suggest({ version: 2 })).last.file.suggestion.uid
  await call('PUT', path, { version: 2, content: `${accepted.content}\n\nMine.` })
  expect((await call('POST', `${path}/suggestion/${third}/accept`)).status).toBe(409)
  expect((await suggest({ version: 2 })).status).toBe(409)
  expect((await suggest({ version: 3, to: 9 })).status).toBe(400)
  editReply = { blocks: [{ type: 'paragraph', sentences: [{ text: 'No source.', sources: [] }] }] }
  forgetTraces()
  expect((await suggest({ version: 3 })).last).toMatchObject({ type: 'error', detail: expect.stringContaining('No source.') })
  expect((await traceOf('edit-file')).sent).not.toContain('No source.')
  expect((await call('GET', path)).body).toMatchObject({ version: 3, suggestion: null })
  await remove()
})

test('moves a review from before there were files', async () => {
  const library = (await call('POST', '/api/libraries', { name: 'Old reviews' })).body.library_uid
  const [row] = await db.select({ id: libraries.id }).from(libraries).where(eq(libraries.uid, library))
  await db.insert(reviews).values({ uid: 'review_old', libraryId: row!.id, topic: 'Old topic', content: {
    language: 'English', questions: ['How?'], summary: 'Short [1].', themes: [{ title: 'Theme', text: 'Long [1].', claims: [1] }, { title: 'No text', text: '', claims: [1] }],
    claims: [{ id: 1, paper: 'paper_x', question: 1, text: 'c', conditions: null, quote: 'q', source: 1 }], links: [],
    sources: [{ id: 'paper_x_c0', number: 1, title: 'X', text: 't', page: 3, paperUid: 'paper_x' }], papers: [{ uid: 'paper_x', title: 'X' }], silent: [], failed: [], dropped: { claims: 0, links: 0, sentences: 0 }, cost: 0.1,
  } })
  expect([await moveOldReviews(), await moveOldReviews()]).toEqual([1, 0])
  const [moved] = (await call('GET', `/api/files?library_uid=${library}`)).body
  const { body } = await call('GET', `/api/files/${moved.file_uid}`)
  expect(body).toMatchObject({ kind: 'review', title: 'Old topic', content: '## In short\n\nShort [1].\n\n## Theme\n\nLong [1].', review: { claims: [{ paper_uid: 'paper_x', source: 1 }] } })
  expect(body.citations).toMatchObject([{ number: 1, paper_uid: 'paper_x', page_number: 3 }])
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
  const ask = async (paper_uid?: string, chat_uid?: string, message = 'What do cats do?') => {
    const response = await app.handle(new Request('http://localhost/api/chat/auto', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message, library_uid: library, paper_uid, chat_uid, fresh: true }),
    }))
    return (await response.text()).trim().split('\n').map((line) => JSON.parse(line))
  }
  const chosen = (mode: string) => [
    { type: 'calls', calls: [{ id: 'route', tool: 'choose_mode', input: mode }] },
    { type: 'results', results: [{ id: 'route', found: 1, added: 1 }] },
  ]

  // An empty library still gets a greeting or a list of papers. Anything else needs a PDF first.
  route = { mode: 'agent' }
  const explained = await ask()
  expect(explained.slice(2)).toMatchObject([
    { type: 'calls', calls: [{ id: 'web', tool: 'search_web', input: 'What do cats do?' }] },
    { type: 'results', results: [{ id: 'web', found: 1, added: 1 }] },
    { type: 'answer', kind: 'web', content: 'Kucing itu hewan [1].', missing: true, citations: [{ number: 1, title: 'All about cats', url: 'https://cats.example/' }] },
  ])
  expect(explained.at(-1).cost).toBeCloseTo(0.0075)
  webIsDown = true
  const offline = await ask()
  expect(offline.at(-2)).toMatchObject({ results: [{ id: 'web', error: expect.stringContaining('no web') }] })
  expect(offline.at(-1)).toMatchObject({ type: 'answer', content: expect.stringContaining('Upload a PDF'), citations: [], missing: true })
  webIsDown = false
  route = { mode: 'literature' }
  expect((await ask()).at(-1)).toMatchObject({ kind: 'literature', citations: [{ reason: 'Explains cats.' }] })
  route = { mode: 'chat' }
  quickReply = 'Halo!'
  forgetTraces()
  const greeting = await ask()
  quickReply = 'Cats sleep [1].'
  expect(greeting.slice(0, 2)).toEqual(chosen('chat'))
  expect(greeting[2]).toMatchObject({ type: 'answer', kind: 'chat', content: 'Halo!', citations: [] })
  expect(greeting[2].cost).toBeCloseTo(0.0025)
  expect((await traceOf('reply-to-chat')).tree).toHaveLength(2)

  // A short message takes its language from what was asked before in this chat, but not in another one.
  route = { mode: 'chat', language: 'English' }
  lastNaming = ''
  await ask(undefined, undefined, 'hi')
  expect(lastNaming).toBe('')
  await ask(undefined, greeting[2].chat_uid, 'hi')
  expect(lastNaming).toBe('Question: What do cats do?')
  route = { mode: 'chat' }

  // A question that the router took for small talk is searched, not sent back to the user.
  quickReply = 'NEEDS_SEARCH'
  const rerouted = await ask()
  expect(rerouted.slice(0, 2)).toEqual(chosen('chat'))
  expect(rerouted[2]).toEqual({ type: 'calls', calls: [{ id: 'reroute', tool: 'choose_mode', input: 'agent' }] })
  expect(rerouted.at(-1)).toMatchObject({ kind: 'web', content: 'Kucing itu hewan [1].' })
  expect(rerouted.at(-1).cost).toBeCloseTo(0.0095)
  quickReply = 'Cats sleep [1].'

  await add('Cats sleep long')
  await add('Rockets fly far')
  route = { mode: 'agent' }
  forgetTraces()
  const agent = await ask()
  expect(agent.slice(0, 2)).toEqual(chosen('agent'))
  expect(agent.at(-1)).toMatchObject({ type: 'answer', content: 'Cats sleep [1].', citations: [{ number: 1, text: 'Cats sleep long' }] })
  expect(agent.at(-1).cost).toBeCloseTo(0.0025)
  expect(agentQuestion).toEndWith('Write in Indonesian.')
  const { body: chat } = await call('GET', `/api/chats/${agent.at(-1).chat_uid}`)
  expect(chat.messages[1].steps[0]).toMatchObject({ tool: 'choose_mode', input: 'agent' })
  const routing = await traceOf('choose-mode')
  expect(JSON.parse(routing.read(routing.top, 'output')!)).toEqual({ mode: 'agent', papers: [] })
  // The answer keeps its own trace, so its name stays the same as without Auto.
  expect((await traceOf('run-research-agent')).tree).toContainEqual(['run-research-agent', 'agent', undefined])

  // The web explains a topic that the library does not cover, but not a paper the user asks about.
  agentReply = 'Not here.\nNOT_IN_LIBRARY'
  expect((await ask()).at(-1)).toMatchObject({ kind: 'web' })
  const searches = webSearches.length
  route = { mode: 'agent', papers: [1] }
  expect((await ask()).at(-1)).toMatchObject({ content: 'Not here.', missing: true })
  route = { mode: 'agent' }
  expect((await ask(uids[0])).at(-1)).toMatchObject({ content: 'Not here.' })
  expect(webSearches).toHaveLength(searches)
  expect(webSearches.join()).not.toContain('sleep long')

  // The agent looks up the part of a question that the papers lack, and sends only words that the user typed.
  graphCall = ['search_web', { words: 'cats sleep long', about: 'limits' }]
  agentReply = 'Cats sleep [1]. On the web they are animals [3].'
  const mixed = (await ask()).at(-1)
  expect(mixed).toMatchObject({ missing: false, citations: [{ number: 1, page_number: 1 }, { number: 3, url: 'https://cats.example/' }] })
  expect(mixed.kind).toBeUndefined()
  expect(mixed.cost).toBeGreaterThan(0.007)
  expect(webSearches.slice(searches)).toEqual(['cats strengths and limitations'])
  // Only from the web: the page says so, and no second search follows.
  agentReply = 'They are animals [3].\nNOT_IN_LIBRARY'
  expect((await ask()).at(-1)).toMatchObject({ kind: 'web', missing: true, content: 'They are animals [3].' })
  expect(webSearches).toHaveLength(searches + 2)
  graphCall = ['explore_graph', { topic: 'animals' }]
  agentReply = 'Cats sleep [1].'

  comparedThings = [{ name: 'Rockets' }, { name: 'Cats' }]
  route = { mode: 'compare', papers: [2, 1] }
  const compare = await ask()
  expect(compare.slice(0, 2)).toEqual(chosen('compare'))
  expect(compare[2].calls).toEqual([{ id: 'locate', tool: 'locate_names', input: 'Rockets, Cats' }])
  // A comparison that lacks one side is not replaced by a web page.
  comparedThings = [{ name: 'Cats' }, { name: 'Mamba' }]
  expect((await ask()).at(-1)).not.toHaveProperty('kind')

  route = { mode: 'literature' }
  const literature = await ask(uids[0])
  expect(literature.slice(0, 2)).toEqual(chosen('literature'))
  expect(literature.at(-1)).toMatchObject({ type: 'answer', kind: 'literature', citations: [{ reason: 'Explains cats.' }] })
  expect(literature.at(-1).cost).toBeCloseTo(0.0025) // Choosing the mode already named the language, so it is not asked again.

  // A review costs time and credit, so Auto only prepares it.
  route = { mode: 'review', papers: [2], topic: 'sleep' }
  expect(await ask()).toEqual([{ type: 'needs_papers', task: 'review', paper_uids: [uids[1]], topic: 'sleep' }])

  const before = (await call('GET', `/api/chats?library_uid=${library}`)).body.length
  comparedThings = [{ name: 'Cats', paper: 1 }]
  route = { mode: 'compare', papers: [1] }
  expect(await ask()).toEqual([...chosen('compare'), { type: 'needs_papers', task: 'compare', paper_uids: [uids[0]] }])
  comparedThings = null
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
  forgetTraces()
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

test('answers the same question from memory in a new chat, until the papers change or the user asks for a new search', async () => {
  const { library, uids, remove } = await inLibrary('Answers', ['Cats sleep long'], ['Rockets fly far'])
  const other = await inLibrary('Other answers', ['Cats sleep elsewhere'])
  const ask = async (message: string, more: object = {}, path = 'auto') => {
    const response = await app.handle(new Request(`http://localhost/api/chat/${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message, library_uid: library, ...more }),
    }))
    return JSON.parse((await response.text()).trim().split('\n').at(-1)!)
  }
  route = { mode: 'agent' }
  const first = await ask('What do cats do?')
  expect(first.remembered_at).toBeUndefined()

  failWith = 'no model may be asked'
  const again = await ask('  what do  CATS do ')
  expect(again).toMatchObject({ type: 'answer', content: first.content, citations: first.citations, subgraph: first.subgraph, remembered_at: first.created_at, cost: 0, steps: [] })
  expect(again.chat_uid).not.toBe(first.chat_uid)
  expect((await call('GET', `/api/chats/${again.chat_uid}`)).body.messages[1].remembered_at).toBe(first.created_at)
  for (const more of [{ fresh: true }, { library_uid: other.library }, { paper_uid: uids[0] }]) expect((await ask('What do cats do?', more)).type).toBe('error')
  expect((await ask('What do cats do?', {}, 'agent')).type).toBe('error')
  expect((await ask('What do cats do in winter?')).type).toBe('error')
  failWith = null

  // The newest answer counts, and a chat that is deleted is forgotten.
  agentReply = 'Cats purr [1].'
  const newer = await ask('What do cats do?', { fresh: true })
  expect((await ask('What do cats do?')).content).toBe('Cats purr [1].')
  await call('DELETE', `/api/chats/${newer.chat_uid}`)
  expect((await ask('What do cats do?')).content).toBe(first.content)

  // An answer that depends on more than the papers, or that failed to find anything, is not kept.
  agentReply = 'Not here.\nNOT_IN_LIBRARY'
  webIsDown = true
  await ask('Where do cats live?')
  expect((await ask('Where do cats live?')).remembered_at).toBeUndefined()
  webIsDown = false
  const web = await ask('Where do cats live?')
  expect((await ask('Where do cats live?'))).toMatchObject({ kind: 'web', remembered_at: web.created_at })
  await db.update(chatTurns).set({ createdAt: sql`now() - interval '2 days'` })
  expect((await ask('Where do cats live?')).remembered_at).toBeUndefined()
  agentReply = 'Cats sleep [1].'
  expect((await ask('What do cats do?')).remembered_at).toBe(first.created_at)

  await call('DELETE', `/api/papers/${uids[1]}`)
  expect((await ask('What do cats do?')).remembered_at).toBeUndefined()
  const [paper] = await db.select().from(papers).where(eq(papers.uid, uids[0]!))
  await reindexPaper(paper!, makePdf(['Cats sleep long']))
  expect((await ask('What do cats do?')).remembered_at).toBeUndefined()
  await remove()
  await other.remove()
})

test('the agent does not run on an empty library', async () => {
  const empty = (await call('POST', '/api/libraries', { name: 'Empty' })).body.library_uid
  const events = await askAgent('cats?', empty)
  expect(events).toHaveLength(1)
  expect(events[0]).toMatchObject({ type: 'answer', cost: 0, citations: [] })
  await call('DELETE', `/api/libraries/${empty}`)
})

test('shows why indexing or answering failed', async () => {
  forgetTraces()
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

const stream = async (path: string, body: object) => {
  const response = await app.handle(new Request(`http://localhost${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))
  return { status: response.status, events: (await response.text()).trim().split('\n').map((line) => JSON.parse(line)) }
}

test('a cheap plan runs at once and keeps what it found out of the trace', async () => {
  const { library, remove } = await inLibrary('Cheap plan', ['First title', 'Cats like boxes'], ['Second title', 'Rockets fly'])
  plannedReply = { steps: [{ do: 'check_all', query: 'is about cats' }, { do: 'search_each', query: 'boxes', step: 1 }] }
  forgetTraces()
  const { events } = await stream('/api/chat/plan', { message: 'Which papers are about cats?', library_uid: library })
  expect(events.filter((e) => e.type === 'calls').flatMap((e) => e.calls).map((c: any) => c.tool)).toEqual(['make_plan', 'check_papers', 'search_each', 'review_sources'])
  expect(events.flatMap((e) => e.results ?? []).find((r: any) => r.id === 's1').found).toBe(1)
  expect(events.at(-1)).toMatchObject({ type: 'answer', content: expect.stringMatching(/^Cats sleep \[1\]\.\n\n\| Paper \| is about cats[^]*\| Yes \[1\][^]*\| Not found \|/) })
  expect(events.at(-1).kind).toBeUndefined()
  const { tree, sent } = await traceOf('run-plan')
  expect(tree).toContainEqual(['write-plan-answer', 'generation', 'run-plan'])
  expect(sent).not.toContain('Cats like boxes')
  await remove()
})

test('a plan takes over from the agent, and never sends words from the papers to the web', async () => {
  const { library, uids, remove } = await inLibrary('Hand over', ['First title', 'Cats like boxes'], ['Second title', 'Rockets fly'])
  const toolsOf = (events: any[]) => events.filter((e) => e.type === 'calls').flatMap((e) => e.calls).map((c: any) => c.tool)
  lookUp = 'plan'
  route = { mode: 'agent' }
  plannedReply = { steps: [{ do: 'check_all', query: 'is about cats' }] }
  const agent = (await stream('/api/chat/agent', { message: 'Which papers are about cats?', library_uid: library })).events
  // The agent may have searched once before the choice was there.
  expect(toolsOf(agent).filter((tool) => tool !== 'search_papers')).toEqual(['make_plan', 'check_papers', 'review_sources'])
  expect(agent.at(-1)).toMatchObject({ type: 'answer', content: expect.stringContaining('| Not found |'), stopped: null })

  // Its words leave the app, so a step on the web still waits for the user, also in Auto.
  plannedReply = { steps: [{ do: 'web', query: 'cats news' }, { do: 'search', query: 'boxes' }] }
  const searched = webSearches.length
  const auto = (await stream('/api/chat/auto', { message: 'What is new about cats?', library_uid: library })).events.at(-1)
  expect(auto).toMatchObject({ kind: 'plan', plan: { status: 'waiting', question: 'What is new about cats?' } })
  expect(webSearches).toHaveLength(searched)

  // The completed question holds a word that only an answer about the papers had.
  completed = 'What is new about cats that sleep?'
  const followUp = (await stream('/api/chat/agent', { message: 'And what is new?', library_uid: library, chat_uid: agent.at(-1).chat_uid })).events
  completed = null
  expect(toolsOf(followUp)).toContain('make_plan')
  expect(followUp.at(-1).kind).toBeUndefined()

  // One paper needs no plan, and an answer that is useless is no reason to fail.
  expect(toolsOf((await stream('/api/chat/agent', { message: 'What do cats like?', library_uid: library, paper_uid: uids[0] })).events)).not.toContain('make_plan')
  lookUp = 'nonsense'
  expect(toolsOf((await stream('/api/chat/agent', { message: 'What do cats like?', library_uid: library })).events)).not.toContain('make_plan')
  lookUp = 'search'
  await remove()
})

test('a plan that uses the web waits, can be edited, and runs only once', async () => {
  const { library, remove } = await inLibrary('Web plan', ['Cats like boxes'])
  plannedReply = { steps: [{ do: 'web', query: 'cats news' }, { do: 'search', query: 'boxes' }] }
  const searched = webSearches.length
  const asked = (await stream('/api/chat/plan', { message: 'Any news about cats?', library_uid: library })).events.at(-1)
  expect(asked).toMatchObject({ kind: 'plan', plan: { status: 'waiting', question: 'Any news about cats?' } })
  expect(webSearches).toHaveLength(searched)

  // The page was closed: the plan is still in the chat.
  const read = async () => (await call('GET', `/api/chats/${asked.chat_uid}`)).body.messages
  const { plan } = (await read())[1]
  expect(plan.steps.map((s: any) => s.do)).toEqual(['web', 'search'])

  const run = (steps: object[]) => stream('/api/chat/plan/run', { plan_uid: plan.uid, steps })
  expect(await run([{ ...plan.steps[1], paper_uid: 'someone_elses' }])).toMatchObject({ status: 400 })
  webIsDown = false
  const edited = [{ ...plan.steps[0], query: 'cat news today' }, plan.steps[1]]
  const { events } = await run(edited)
  expect(webSearches.slice(searched)).toEqual(['cat news today'])
  expect(events.at(-1)).toMatchObject({ type: 'answer', chat_uid: asked.chat_uid })
  const messages = await read()
  expect(messages).toHaveLength(2)
  expect(messages[1]).toMatchObject({ content: events.at(-1).content, plan: { status: 'done' } })
  expect(messages[1].steps.map((s: any) => s.tool)).toEqual(['make_plan', 'search_web', 'search_papers', 'review_sources'])
  expect((await run(edited)).status).toBe(409)
  await remove()
})

test('a plan that fails can be started again, and a cancelled one cannot', async () => {
  const { library, remove } = await inLibrary('Failing plan', ['Cats like boxes'])
  plannedReply = { steps: [{ do: 'web', query: 'cats news' }] }
  const { plan } = (await stream('/api/chat/plan', { message: 'News?', library_uid: library })).events.at(-1)
  const run = () => stream('/api/chat/plan/run', { plan_uid: plan.uid, steps: plan.steps })
  failWith = 'No credit'
  try {
    expect((await run()).events.at(-1)).toMatchObject({ type: 'error' })
  } finally {
    failWith = null
  }
  expect((await call('POST', '/api/chat/plan/cancel', { plan_uid: plan.uid })).status).toBe(200)
  expect((await run()).status).toBe(409)
  await remove()
})

test('an unclear question is answered with options, and not asked twice', async () => {
  const { library, remove } = await inLibrary('Unclear', ['Cats like boxes'])
  plannedReply = { steps: [{ do: 'search', query: 'boxes' }], ask: { question: 'Which cats?', options: ['Big', 'Small'] } }
  const ask = async (more: object) => (await stream('/api/chat/plan', { message: 'Cats?', library_uid: library, ...more })).events.at(-1)
  expect(await ask({})).toMatchObject({ kind: 'clarify', content: 'Which cats?', options: ['Big', 'Small'] })
  expect((await ask({ may_ask: false })).kind).toBeUndefined()
  await remove()
})

test('keeps notes and read papers across chats, and connects them to papers and topics', async () => {
  const { library, uids, remove } = await inLibrary('Memory', ['Alpha-RAG scores 5 on Beds against Beta-RAG'], ['Gamma-RAG scores 6 on Beds against Beta-RAG'], ['Rocket uses Fuel'])
  const memory = async () => (await call('GET', `/api/memory?library_uid=${library}`)).body
  expect(await memory()).toEqual({ notes: [], read: [], next: [] })

  const saved = await call('POST', '/api/memory/notes', { library_uid: library, text: ' Beds is too small. ', question: 'What is Beds?', paper_uids: [uids[0]] })
  expect(saved.status).toBe(200)
  const { notes, next } = await memory()
  expect(notes).toEqual([{ note_uid: saved.body.note_uid, text: 'Beds is too small.', question: 'What is Beds?', paper_uids: [uids[0]], topics: ['Beds'], created_at: expect.any(String) }])
  expect(next.map((p: any) => p.paper_uid)).toEqual([uids[1]])
  expect(next[0].via).toContain('Beds')

  expect((await call('PUT', `/api/papers/${uids[1]}/read`, { read: true })).status).toBe(200)
  expect(await memory()).toMatchObject({ read: [uids[1]], next: [] })
  await call('PUT', `/api/papers/${uids[1]}/read`, { read: false })
  expect(await memory()).toMatchObject({ read: [], next: [{ paper_uid: uids[1] }] })

  const { nodes, edges } = (await call('GET', `/api/memory/graph?library_uid=${library}`)).body
  const linked = (type: string) => edges.filter((e: any) => e.type === type).map((e: any) => [e.source, e.target])
  expect(linked('WROTE')).toEqual([[library, saved.body.note_uid]])
  expect(linked('FROM')).toEqual([[saved.body.note_uid, uids[0]]])
  const beds = nodes.find((n: any) => n.properties.name === 'Beds').id
  expect(linked('ON')).toEqual([[saved.body.note_uid, beds]])
  expect(linked('MENTIONS')).toContainEqual([uids[1], beds])

  const other = await inLibrary('Other memory', ['Alpha-RAG scores 5 on Beds against Beta-RAG'])
  expect((await call('GET', `/api/memory?library_uid=${other.library}`)).body).toEqual({ notes: [], read: [], next: [] })
  expect((await call('POST', '/api/memory/notes', { library_uid: other.library, text: 'Mine', paper_uids: [uids[0]] })).status).toBe(400)
  expect((await call('POST', '/api/memory/notes', { library_uid: library, text: '  ', paper_uids: [] })).status).toBe(400)
  expect((await call('POST', '/api/memory/notes', { library_uid: 'lib_gone', text: 'Mine', paper_uids: [] })).status).toBe(404)
  await other.remove()

  const change = (text: string, uid = saved.body.note_uid) => call('PUT', `/api/memory/notes/${uid}`, { text })
  expect((await change(' Beds is\nfine. ')).status).toBe(200)
  const changed = (await call('GET', `/api/memory?library_uid=${library}`)).body.notes.find((n: any) => n.note_uid === saved.body.note_uid)
  expect(changed).toMatchObject({ text: 'Beds is\nfine.', question: 'What is Beds?', paper_uids: [uids[0]] })
  expect((await change('  ')).status).toBe(400)
  expect((await change('Mine', 'note_gone')).status).toBe(404)
  expect((await call('DELETE', `/api/memory/notes/${saved.body.note_uid}`)).status).toBe(200)
  expect((await call('DELETE', `/api/memory/notes/${saved.body.note_uid}`)).status).toBe(404)
  expect(await memory()).toEqual({ notes: [], read: [], next: [] })
  await remove()
})

test('memory stays connected when a paper is indexed again, and leaves with its library', async () => {
  const { library, uids, remove } = await inLibrary('Again', ['Alpha-RAG scores 5 on Beds against Beta-RAG'], ['Gamma-RAG scores 6 on Beds against Beta-RAG'])
  await call('POST', '/api/memory/notes', { library_uid: library, text: 'Look at Beds', paper_uids: [uids[0]] })
  const memory = async () => (await call('GET', `/api/memory?library_uid=${library}`)).body
  const before = await memory()
  const [paper] = await db.select().from(papers).where(eq(papers.uid, uids[0]!))
  await reindexPaper(paper!, makePdf(['Alpha-RAG scores 5 on Beds against Beta-RAG']))
  expect(await memory()).toEqual(before)

  await call('DELETE', `/api/papers/${uids[0]}`)
  expect(await memory()).toMatchObject({ notes: [{ text: 'Look at Beds', paper_uids: [], topics: ['Beds'] }], next: [{ paper_uid: uids[1] }] })

  await remove()
  const driver = neo4j.driver(env.neo4jUrl, neo4j.auth.basic(env.neo4jUser, env.neo4jPassword))
  expect((await driver.executeQuery('MATCH (n:Note|Reader) RETURN count(n) AS n')).records[0]!.get('n').toNumber()).toBe(0)
  await driver.close()
})

test('the agent can recall notes, never as a source, and never sends them to Langfuse', async () => {
  const { library, uids, remove } = await inLibrary('Recall', ['Alpha-RAG scores 5 on Beds against Beta-RAG'], ['Gamma-RAG scores 6 on Beds against Beta-RAG'])
  const recall = () => useGraphTool('recall_memory', { topic: 'Beds' }, library)
  expect((await recall()).result).toMatchObject({ found: 0, added: 0 })
  expect(lastPrompt).toContain('has not saved anything')

  await call('POST', '/api/memory/notes', { library_uid: library, text: 'Secret thought about Beds', paper_uids: [uids[0]] })
  forgetTraces()
  const { result, answer } = await recall()
  expect(result).toMatchObject({ found: 1, added: 0 })
  expect(lastPrompt).toContain('Secret thought about Beds')
  expect(lastPrompt).toContain('not evidence')
  expect(JSON.stringify(answer.citations)).not.toContain('Secret thought')
  const { sent } = await traceOf('run-research-agent')
  expect(sent).toContain('recall_memory')
  expect(sent).not.toContain('Secret thought')
  expect(sent).not.toContain('Cats sleep [1]')
  await remove()
})

test('search_papers can search inside one paper, and says when it cannot', async () => {
  const hidden = await inLibrary('Hidden paper', ['Gamma title', 'Cats hide'])
  const { library, remove } = await inLibrary('One paper', ['Alpha title', 'Cats run'], ['Beta title', 'Cats sleep'])
  const search = async (args: object) => {
    const { sources, note } = await createTools({ libraryUid: library }).find((tool) => tool.name === 'search_papers')!.run({ query: 'cats', ...args })
    return { texts: sources.map((s) => s.text).sort(), note }
  }
  expect((await search({})).texts).toEqual(expect.arrayContaining(['Cats run', 'Cats sleep']))
  const inside = await search({ paper: 'alpha' })
  expect(inside.texts).toContain('Cats run')
  expect(inside.texts).not.toContain('Cats sleep')
  expect(await search({ paper: 'title' })).toEqual({ texts: [], note: expect.stringContaining('Several papers match') })
  expect(await search({ paper: 'Gamma' })).toEqual({ texts: [], note: expect.stringContaining('No paper in the library is called') })
  await remove()
  await hidden.remove()
})

test('read_section reads one part of one paper in order, and says when it cannot', async () => {
  const pages = ['Alpha title', 'Cats are the problem', 'Cats are sorted by box', 'Best cats score 5', ...Array.from({ length: 13 }, (_, i) => `Rockets score ${i}`), 'Cats in the appendix']
  const { library, uids, remove } = await inLibrary('Sections', pages, ['Beta title', 'Rockets fly'])
  const [paper] = await db.select().from(papers).where(eq(papers.uid, uids[0]!))
  const titles = (await call('GET', `/api/papers?library_uid=${library}`)).body.map((p: any) => p.title)
  const alpha = titles.find((t: string) => t.includes('Alpha'))
  const sections = ['Title and authors', '1 Introduction', '2 Box Sorting', ...Array(14).fill('3 Experiments'), 'A Results']
  for (const [position, section] of sections.entries()) {
    await db.update(chunks).set({ section }).where(and(eq(chunks.paperId, paper!.id), eq(chunks.position, position)))
  }
  const readIn = async (libraryUid: string, args: object) => {
    const { sources, note } = await createTools({ libraryUid }).find((tool) => tool.name === 'read_section')!.run({ paper: alpha, about: 'cats', ...args })
    return { texts: sources.map((s) => s.text), note }
  }
  const read = (args: object) => readIn(library, args)

  expect(await read({ part: 'method' })).toEqual({ texts: ['Cats are sorted by box'], note: undefined })

  const results = await read({ part: 'results' })
  expect(results.texts).toHaveLength(12)
  expect(results.texts[0]).toBe('Best cats score 5')
  expect(results.note).toContain('This part has 14 passages. These 12')
  const numbers = results.texts.slice(1).map((text) => Number(text.match(/\d+/)?.[0]))
  expect(numbers).toEqual([...numbers].sort((a, b) => a - b))

  const missing = await read({ part: 'limitations' })
  expect(missing.note).toContain('No section of this paper is recognised as its limitations')
  expect(missing.texts.length).toBeGreaterThan(0)

  expect((await read({ paper: 'Gamma', part: 'method' })).note).toContain('No paper in the library is called')
  expect((await read({ paper: 'title', part: 'method' })).note).toContain('Several papers match')
  const elsewhere = await inLibrary('No sections', ['Gamma title'])
  expect((await readIn(elsewhere.library, { part: 'method' })).texts).toEqual([])
  await elsewhere.remove()
  await remove()
})

test('the provider can be set in the app, and its key never comes back', async () => {
  const read = async () => (await call('GET', '/api/settings')).body
  const before = await read()
  const secret = 'sk-chat-1234567890'
  const other = { url: 'https://chat.test/v1/', model: 'Chat Model' }

  expect((await call('PUT', '/api/settings/chat', { ...other, url: 'chat.test' })).status).toBe(400)
  // The key in use must not go to a new address.
  expect((await call('PUT', '/api/settings/chat', other)).body.detail).toContain('for this address')
  expect(await read()).toEqual(before)

  const saved = await call('PUT', '/api/settings/chat', { ...other, key: secret })
  expect(saved.body.chat).toEqual({ url: 'https://chat.test/v1', model: 'Chat Model', has_key: true, key_end: '7890', from: 'app' })
  expect(JSON.stringify([saved.body, await read()])).not.toContain(secret)
  expect(saved.body.general).toEqual(before.general)

  // Another model at the same address keeps the key.
  await call('PUT', '/api/settings/chat', { ...other, model: 'Second Model' })
  await loadSettings()
  expect([env.chatUrl, env.chatModel, env.chatKey]).toEqual(['https://chat.test/v1', 'Second Model', secret])

  expect((await call('POST', '/api/settings/general/check')).body).toEqual({ works: true })
  failWith = 'invalid key'
  const failed = await call('POST', '/api/settings/chat/check')
  failWith = null
  expect(failed.status).toBe(502)
  expect(failed.body.detail).toContain('invalid key')
  fetchSpy.mockRejectedValueOnce(new TypeError('Unable to connect'))
  const unreachable = await call('POST', '/api/settings/chat/check')
  expect(unreachable).toMatchObject({ status: 502, body: { detail: 'No answer from https://chat.test/v1: Unable to connect' } })

  expect((await call('DELETE', '/api/settings/chat')).body).toEqual(before)
})
