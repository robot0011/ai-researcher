import { expect, test } from 'bun:test'
import { streamLines } from '../src/stream'

const request = new Request('http://app.test')

test('sends empty lines while a step is quiet, so the connection stays open', async () => {
  const response = streamLines(request, async function* () {
    yield { step: 1 }
    await Bun.sleep(60)
    yield { step: 2 }
  }, String, 10)
  const text = await response.text()
  expect(text).toMatch(/^\{"step":1\}\n\n+\{"step":2\}\n$/)
})

test('a failure after the start is sent as the last event', async () => {
  const response = streamLines(request, async function* () {
    yield { step: 1 }
    throw new Error('no credits')
  }, (error) => (error as Error).message)
  expect((await response.text()).trim().split('\n').map((line) => JSON.parse(line))).toEqual([{ step: 1 }, { type: 'error', detail: 'no credits' }])
})

test('stops the work when the reader leaves', async () => {
  let stopped = false
  const response = streamLines(request, async function* (signal) {
    signal.addEventListener('abort', () => (stopped = true))
    yield { step: 1 }
    await Bun.sleep(40)
  }, String, 10)
  const reader = response.body!.getReader()
  await reader.read()
  await reader.cancel()
  await Bun.sleep(60)
  expect(stopped).toBe(true)
})
