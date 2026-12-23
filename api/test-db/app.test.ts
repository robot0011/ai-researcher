import './setup'
import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test'
import { readdir } from 'node:fs/promises'

const { app } = await import('../src/app')
const { closeDatabase, prepareDatabase } = await import('../src/db')
const { closeGraph, prepareGraph } = await import('../src/graph')
const { env } = await import('../src/env')

process.env.OPENROUTER_API_KEY = 'test'

// A tiny PDF with one line of text per page.
function makePdf(lines: string[]): Uint8Array<ArrayBuffer> {
  const kids = lines.map((_, i) => `${4 + i * 2} 0 R`).join(' ')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${kids}] /Count ${lines.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...lines.flatMap((line, i) => {
      const stream = `BT /F1 12 Tf 20 100 Td (${line}) Tj ET`
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 200] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`,
        `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
      ]
    }),
  ]
  let body = '%PDF-1.4\n'
  const offsets = objects.map((object, i) => {
    const offset = body.length
    body += `${i + 1} 0 obj\n${object}\nendobj\n`
    return String(offset).padStart(10, '0')
  })
  const xref = body.length
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${o} 00000 n \n`).join('')}`
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
  return new TextEncoder().encode(body)
}

// Stand-in for OpenRouter: text about cats and text about rockets point in different directions.
let failWith: string | null = null
let lastPrompt = ''
const fakeFetch = async (url: string | URL | Request, init?: RequestInit) => {
  if (failWith) return Response.json({ error: { message: failWith } }, { status: 402 })
  const body = JSON.parse(String(init?.body))
  if (String(url).endsWith('/embeddings')) {
    const vector = (text: string) => Array.from({ length: 768 }, (_, i) => (i === (/cat/i.test(text) ? 0 : 1) ? 1 : 0))
    return Response.json({ data: body.input.map((text: string, index: number) => ({ index, embedding: vector(text) })) })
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
  return Response.json({ choices: [{ message: { content: 'Cats sleep [1].' } }] })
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

const fetchSpy = spyOn(globalThis, 'fetch')
beforeAll(async () => {
  fetchSpy.mockImplementation(fakeFetch as unknown as typeof fetch)
  await Promise.all([prepareDatabase(), prepareGraph()])
})
afterAll(async () => {
  fetchSpy.mockRestore()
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

test('shows why indexing or answering failed', async () => {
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
