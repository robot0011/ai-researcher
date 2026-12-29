import { afterAll, afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { embed } from '../src/embeddings'

const key = process.env.OPENROUTER_API_KEY
const fetchSpy = spyOn(globalThis, 'fetch')
afterAll(() => fetchSpy.mockRestore())
const vector = (n: number) => Array(768).fill(n)
const reply = (body: unknown, status = 200) => fetchSpy.mockImplementation((async () => Response.json(body, { status })) as unknown as typeof fetch)

beforeEach(() => { process.env.OPENROUTER_API_KEY = 'test' })
afterEach(() => { process.env.OPENROUTER_API_KEY = key ?? ''; fetchSpy.mockReset() })

test('returns vectors in input order', async () => {
  reply({ data: [{ index: 1, embedding: vector(2) }, { index: 0, embedding: vector(1) }] })
  expect((await embed(['a', 'b'])).map((v) => v[0])).toEqual([1, 2])
})

test('reports provider errors, including ones sent with status 200', async () => {
  reply({ error: { message: 'no credits' } }, 402)
  expect(embed(['a'])).rejects.toThrow('no credits')
  reply({ error: { message: 'overloaded' } })
  expect(embed(['a'])).rejects.toThrow('overloaded')
})

test('rejects missing vectors, wrong dimensions and a missing key', async () => {
  reply({ data: [] })
  expect(embed(['a'])).rejects.toThrow('Expected 1')
  reply({ data: [{ index: 0, embedding: [1] }] })
  expect(embed(['a'])).rejects.toThrow('768')
  process.env.OPENROUTER_API_KEY = ''
  expect(embed(['a'])).rejects.toThrow('OPENROUTER_API_KEY')
})

test('asks once more after a failure on the server, but not after a refusal', async () => {
  const answers = (...replies: Response[]) => {
    fetchSpy.mockReset()
    for (const r of replies) fetchSpy.mockResolvedValueOnce(r)
  }
  const down = () => Response.json({ error: { message: 'Catalog snapshot read timed out' } }, { status: 503 })
  answers(down(), Response.json({ data: [{ index: 0, embedding: vector(1) }] }))
  expect(await embed(['a'])).toHaveLength(1)

  answers(down(), down())
  await expect(embed(['a'])).rejects.toThrow('503')
  expect(fetchSpy).toHaveBeenCalledTimes(2)

  answers(Response.json({ error: { message: 'no credits' } }, { status: 402 }))
  await expect(embed(['a'])).rejects.toThrow('no credits')
  expect(fetchSpy).toHaveBeenCalledTimes(1)
})
