import { afterAll, afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { HumanMessage } from '@langchain/core/messages'
import { callModel } from '../src/agent-model'
import { env } from '../src/env'
import { LLMError, SHORT_REPLY, generate } from '../src/llm'

const before = { chatUrl: env.chatUrl, chatModel: env.chatModel, exaKey: env.exaKey }
const keys = { CHAT_API_KEY: process.env.CHAT_API_KEY, OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY }
const fetchSpy = spyOn(globalThis, 'fetch')
let sent: { url: string; key: string | null; model: string }[] = []

const reply = (body: unknown, status = 200) => fetchSpy.mockImplementation((async (input: string | URL | Request, init?: RequestInit) => {
  const request = new Request(input, init)
  sent.push({ url: request.url, key: request.headers.get('authorization'), model: ((await request.json()) as { model: string }).model })
  return Response.json(body, { status })
}) as unknown as typeof fetch)
const answer = { id: 'x', object: 'chat.completion', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'Hello' } }], usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 } }
const askAgent = () => callModel([new HumanMessage('Hi')], { tools: [], mayUseTools: true })

beforeEach(() => {
  sent = []
  Object.assign(env, { chatUrl: 'https://chat.test/v1', chatModel: 'Other Model', exaKey: '' })
  Object.assign(process.env, { CHAT_API_KEY: 'chat-key', OPENROUTER_API_KEY: 'router-key' })
})
afterEach(() => {
  Object.assign(env, before)
  for (const [name, value] of Object.entries(keys)) value === undefined ? delete process.env[name] : (process.env[name] = value)
  fetchSpy.mockReset()
})
afterAll(() => fetchSpy.mockRestore())

test('chat goes to the other provider with its own key and model', async () => {
  reply(answer)
  await generate('test', 'system', 'user')
  expect((await askAgent()).cost).toBe(0)
  const expected = { url: 'https://chat.test/v1/chat/completions', key: 'Bearer chat-key', model: 'Other Model' }
  expect(sent).toEqual([expected, expected])
})

test('without a key for Exa, a web search stays with OpenRouter', async () => {
  reply(answer)
  await generate('test', 'system', 'user', { web: true })
  expect(sent).toEqual([{ url: `${env.openRouterUrl}/chat/completions`, key: 'Bearer router-key', model: env.openRouterModel }])
})

test('with a key for Exa, Exa searches and the chat provider writes from the pages', async () => {
  env.exaKey = 'exa-key'
  const requests: { url: string; key: string | null; body: any }[] = []
  fetchSpy.mockImplementation((async (input: string, init: RequestInit) => {
    const headers = new Headers(init.headers)
    requests.push({ url: input, key: headers.get('x-api-key') ?? headers.get('authorization'), body: JSON.parse(String(init.body)) })
    return Response.json(input.includes('exa.ai')
      ? { results: [{ url: 'https://cats.test/', title: null, publishedDate: '2026-12-01', highlights: ['Cats', 'sleep'] }], costDollars: { total: 0.007 } }
      : answer)
  }) as unknown as typeof fetch)
  const { text, pages, cost } = await generate('test', 'system', 'What do cats do?', { web: true })
  expect(requests.map((r) => [r.url, r.key])).toEqual([['https://api.exa.ai/search', 'exa-key'], ['https://chat.test/v1/chat/completions', 'Bearer chat-key']])
  expect(requests[0]!.body.query).toBe('What do cats do?')
  expect(requests[1]!.body.tools).toBeUndefined()
  expect(requests[1]!.body.messages[1].content).toContain('Cats ... sleep')
  expect({ text, pages, cost }).toEqual({ text: 'Hello', pages: [{ url: 'https://cats.test/', title: 'https://cats.test/', text: 'Cats ... sleep' }], cost: 0.007 })
})

test('shows why Exa refused a search', async () => {
  env.exaKey = 'exa-key'
  reply({ error: 'out of credits' }, 402)
  await expect(generate('test', 'system', 'user', { web: true })).rejects.toThrow('out of credits')
  expect(sent).toHaveLength(1)
})

test('a call that asks for OpenRouter stays there, with its key and model', async () => {
  reply(answer)
  await generate('test', 'system', 'user', { openRouter: true })
  expect(sent).toEqual([{ url: `${env.openRouterUrl}/chat/completions`, key: 'Bearer router-key', model: env.openRouterModel }])
})

test('shows why the other provider refused a request', async () => {
  reply({ message: 'Bad Request', errors: ['model: unknown'] }, 400)
  await expect(generate('test', 'system', 'user')).rejects.toThrow('model: unknown')
  await expect(askAgent()).rejects.toThrow('model: unknown')
})

test('never sends the OpenRouter key to the other provider', async () => {
  reply(answer)
  process.env.CHAT_API_KEY = ''
  await expect(generate('test', 'system', 'user')).rejects.toThrow('CHAT_API_KEY is empty')
  expect(sent).toEqual([])
})

test('limits the reply only at OpenRouter, because the other provider counts its reasoning too', async () => {
  const limits: unknown[] = []
  fetchSpy.mockImplementation((async (_: unknown, init?: RequestInit) => {
    limits.push(JSON.parse(String(init?.body)).max_tokens)
    return Response.json(answer)
  }) as unknown as typeof fetch)
  await generate('test', 'system', 'user', { maxTokens: 50 })
  env.chatUrl = env.openRouterUrl
  await generate('test', 'system', 'user', { maxTokens: 50 })
  expect(limits).toEqual([undefined, 50])
})

test('OpenRouter tries Baidu first for the model that is cheap there, and only for that one', async () => {
  const asked: unknown[] = []
  fetchSpy.mockImplementation((async (input: string | URL | Request, init?: RequestInit) => {
    asked.push(((await new Request(input, init).json()) as { provider?: unknown }).provider)
    return Response.json({ ...answer, usage: { ...answer.usage, cost: 0.01 } })
  }) as unknown as typeof fetch)
  const cheap = 'deepseek/deepseek-v4.1-flash-1214'
  const askBoth = async (chatUrl: string, chatModel: string) => {
    Object.assign(env, { chatUrl, chatModel })
    await generate('test', 'system', 'user')
    await askAgent()
  }
  await askBoth(env.openRouterUrl, cheap)
  await askBoth(env.openRouterUrl, 'deepseek/deepseek-v4.1-flash')
  await askBoth('https://chat.test/v1', cheap)
  const baidu = { order: ['baidu'] }
  expect(asked).toEqual([baidu, baidu, undefined, undefined, undefined, undefined])
})

test('an unknown price is still an error with OpenRouter', async () => {
  env.chatUrl = env.openRouterUrl
  reply(answer)
  await expect(askAgent()).rejects.toThrow('price')
})

test('a reply that takes too long is a failure of the model, so one slow paper does not end a whole task', async () => {
  fetchSpy.mockRejectedValue(new DOMException('The operation timed out.', 'TimeoutError'))
  const failed = generate('test', 'system', 'user')
  await expect(failed).rejects.toBeInstanceOf(LLMError)
  await expect(failed).rejects.toThrow('did not answer in time')
})

test('no provider gets longer than two minutes, and a short reply gets less', async () => {
  const timeoutSpy = spyOn(AbortSignal, 'timeout')
  reply(answer)
  await generate('test', 'system', 'user')
  await generate('test', 'system', 'user', { timeout: SHORT_REPLY })
  const waits = timeoutSpy.mock.calls.map(([wait]) => wait)
  timeoutSpy.mockRestore()
  expect(waits).toEqual([120_000, 30_000])
})

test('a request that the user stops is not a failure of the model', async () => {
  fetchSpy.mockRejectedValue(new DOMException('Stopped.', 'AbortError'))
  await expect(generate('test', 'system', 'user')).rejects.toMatchObject({ name: 'AbortError' })
})
