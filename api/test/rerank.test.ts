import { afterAll, afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { rerank } from '../src/rerank'

const key = process.env.OPENROUTER_API_KEY
const fetchSpy = spyOn(globalThis, 'fetch')
afterAll(() => fetchSpy.mockRestore())
const reply = (body: unknown, status = 200) => fetchSpy.mockImplementation((async () => Response.json(body, { status })) as unknown as typeof fetch)
const passage = (text: string) => ({ title: 'Paper', section: '1 Introduction', text })
const passages = ['a', 'b', 'c'].map(passage)

beforeEach(() => { process.env.OPENROUTER_API_KEY = 'test' })
afterEach(() => { process.env.OPENROUTER_API_KEY = key ?? ''; fetchSpy.mockReset() })

test('keeps the most relevant passages, best first, and sends their title and section', async () => {
  reply({ results: [{ index: 0, relevance_score: 0.1 }, { index: 2, relevance_score: 0.9 }, { index: 1, relevance_score: 0.5 }] })
  expect((await rerank('question', passages, 2)).map((p) => p.text)).toEqual(['c', 'b'])
  const sent = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body))
  expect([sent.query, sent.documents[0]]).toEqual(['question', 'Paper\n1 Introduction\na'])
})

test('does not pay for sorting when every passage is kept anyway', async () => {
  expect(await rerank('question', passages, 3)).toEqual(passages)
  expect(fetchSpy).not.toHaveBeenCalled()
})

test('a failed or incomplete reply is an error, not the old order', async () => {
  reply({ error: { message: 'no credits' } }, 402)
  await expect(rerank('question', passages, 2)).rejects.toThrow('no credits')
  reply({ error: { message: 'overloaded' } })
  await expect(rerank('question', passages, 2)).rejects.toThrow('overloaded')
  reply({ results: [{ index: 0, relevance_score: 1 }] })
  await expect(rerank('question', passages, 2)).rejects.toThrow('Expected 3')
  reply({ results: [0, 1, 7].map((index) => ({ index, relevance_score: 1 })) })
  await expect(rerank('question', passages, 2)).rejects.toThrow('Expected 3')
})
