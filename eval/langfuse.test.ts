import { afterEach, expect, test } from 'bun:test'
import type { Judged } from './judge'
import { sendToLangfuse, toScores } from './langfuse'
import type { Question } from './score'

const question: Question = { id: 'q', paper: 'A', language: 'en', question: 'Why?', answer: 'Because', evidence: [] }
const row = (over: Partial<Judged> = {}): Judged => ({
  key: 'q|agent|1|x', id: 'q', mode: 'agent', content: 'It is so', sources: [{ paper: 'A', page: 4, text: 'PRIVATE PASSAGE' }],
  cost: 0.001, seconds: 3, verdict: 'partial', reason: 'half', cites: false,
  steps: [{ tool: 'search_papers', input: 'why', start: 0, end: 1, found: 5, added: 5 }], ...over,
})

// Stand-in for Langfuse on this machine. It keeps what it receives and can refuse one kind of request.
let server: ReturnType<typeof Bun.serve> | undefined
afterEach(() => server?.stop(true))
function fakeLangfuse(refuse?: string, rejectedScores = 0) {
  const received: { path: string; body: string }[] = []
  const items: object[] = []
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      const path = new URL(request.url).pathname
      const raw = new Uint8Array(await request.arrayBuffer())
      const body = new TextDecoder().decode(raw[0] === 0x1f && raw[1] === 0x8b ? Bun.gunzipSync(raw) : raw)
      received.push({ path, body })
      if (refuse && path.includes(refuse)) return Response.json({ message: 'refused' }, { status: 400 })
      if (path.endsWith('/projects')) return Response.json({ data: [{ id: 'p1', name: 'test', metadata: {}, organization: { id: 'o', name: 'o' } }] })
      if (path.endsWith('/dataset-items') && request.method === 'POST') {
        const item = { ...JSON.parse(body), status: 'ACTIVE', datasetId: 'd1', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }
        items.push(item)
        return Response.json(item)
      }
      if (path.endsWith('/dataset-items')) return Response.json({ data: items, meta: { page: 1, limit: 50, totalItems: items.length, totalPages: 1 } })
      if (path.includes('/datasets')) return Response.json({ id: 'd1', name: 'research-papers', metadata: {}, projectId: 'p1', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' })
      if (path.endsWith('/scores')) return Response.json({ rejected: rejectedScores, errors: [] }, { status: 207 })
      return Response.json({})
    },
  })
  return { received, account: { publicKey: 'pk-test', secretKey: 'sk-test', baseUrl: `http://127.0.0.1:${server.port}` } }
}
const evaluation = { questions: [question], rows: [row(), row({ key: 'q|agent|2|y', content: 'Second try' })], model: 'm', label: 'today' }

test('turns a grade into numbers and leaves out what was not measured', () => {
  expect(toScores(row()).map((s) => [s.name, s.value])).toEqual([['correctness', 0.5], ['seconds', 3], ['cites_evidence', 0]])
  expect(toScores(row({ cites: null }), 'correct').map((s) => s.name)).toEqual(['correctness', 'seconds', 'human_correctness'])
})

test('sends every attempt, step and score, but never the passages', async () => {
  const { received, account } = fakeLangfuse()
  const sent = await sendToLangfuse(account, evaluation)
  expect(sent.map((s) => s.mode)).toEqual(['agent'])

  const all = received.map((r) => r.body).join('\n')
  for (const text of ['It is so', 'Second try', 'search_papers', 'A p.4', 'correctness', 'cites_evidence']) expect(all).toContain(text)
  expect(all).not.toContain('PRIVATE PASSAGE')
})

test.each([
  ['/projects', 'refused'],
  ['/otel', 'Bad Request'],
  ['/scores', 'did not accept'],
])('fails loudly when Langfuse refuses %s', async (path, reason) => {
  const { account } = fakeLangfuse(path)
  const outcome = await sendToLangfuse(account, evaluation).then(() => 'sent', String)
  expect(outcome).toContain(reason)
  expect(outcome).not.toContain('duplicate registration')
}, 20_000)

test('fails loudly when only some scores are rejected', async () => {
  const { account } = fakeLangfuse(undefined, 2)
  await expect(sendToLangfuse(account, evaluation)).rejects.toThrow('rejected 2 of')
})
