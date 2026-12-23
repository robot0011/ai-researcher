import { afterEach, expect, spyOn, test } from 'bun:test'
import { startActiveObservation } from '@langfuse/tracing'
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace-base'
import { hidePassages, observeAgent, startTracing, tracingAccount } from '../src/tracing'

const KEYS = ['LANGFUSE_PUBLIC_KEY', 'LANGFUSE_SECRET_KEY', 'LANGFUSE_BASE_URL']
const before = KEYS.map((key) => process.env[key])
const set = (...values: string[]) => KEYS.forEach((key, i) => { process.env[key] = values[i] ?? '' })
afterEach(() => set(...before.map((value) => value ?? '')))

test('tracing is off without keys, and half a configuration is an error', () => {
  set()
  expect(tracingAccount()).toBeNull()
  set('project', 'secret', 'https://example.test')
  expect(tracingAccount()).toEqual({ publicKey: 'project', secretKey: 'secret', baseUrl: 'https://example.test' })
  set('project', '', 'https://example.test')
  expect(tracingAccount).toThrow('LANGFUSE_SECRET_KEY')
  set('project', 'secret')
  expect(tracingAccount).toThrow('LANGFUSE_BASE_URL')
})

test('removes the text of every source and keeps where it came from', () => {
  const prompt = '<source number="1" page="4">\nPRIVATE "a" \\ b\n</source>\n\n<source number="2" paper="x > y" page="5">\nPRIVATE\n</source>\n\nQuestion: why?'
  const hidden = JSON.parse(hidePassages(JSON.stringify([{ role: 'user', content: prompt }])))[0].content
  expect(hidden).not.toContain('PRIVATE')
  for (const kept of ['number="1" page="4"', 'number="2" paper="x', 'Question: why?']) expect(hidden).toContain(kept)
})

test('a refused delivery is printed and does not break the work', async () => {
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('bad key', { status: 401 }) })
  const printed = spyOn(console, 'error').mockImplementation(() => {})
  const stop = startTracing({ publicKey: 'p', secretKey: 's', baseUrl: `http://127.0.0.1:${server.port}` })
  try {
    expect(await startActiveObservation('work', async () => 'done')).toBe('done')
    await stop()
    expect(printed.mock.calls.flat().map(String).join(' ')).toMatch(/401|Unauthorized/)
  } finally {
    printed.mockRestore()
    server.stop(true)
  }
})

test('an agent run holds its steps, and leaving early closes it as a warning', async () => {
  const exporter = new InMemorySpanExporter()
  const stop = startTracing({ publicKey: 'p', secretKey: 's', baseUrl: 'http://127.0.0.1:1' }, exporter)
  try {
    const reader = new AbortController()
    const events = observeAgent('run', { input: 'why?' }, reader.signal, async function* () {
      yield await startActiveObservation('first', async () => 1)
      yield await startActiveObservation('second', async () => 2)
      reader.signal.throwIfAborted()
    })
    const seen: number[] = []
    const reading = (async () => {
      for await (const event of events) {
        seen.push(event)
        if (event === 2) reader.abort()
      }
    })()
    await expect(reading).rejects.toThrow()
    expect(seen).toEqual([1, 2])
    for (let i = 0; i < 100 && exporter.getFinishedSpans().length < 3; i++) await Bun.sleep(50)
    const spans = exporter.getFinishedSpans()
    const run = spans.find((s) => s.name === 'run')!
    expect(run.attributes['langfuse.observation.level']).toBe('WARNING')
    expect(JSON.stringify(run.resource.attributes)).not.toContain(process.execPath.split(/[\\/]/).at(-1)!)
    expect(run.resource.attributes['service.name']).toBe('ai-researcher-api')
    expect(spans.filter((s) => s.parentSpanContext?.spanId === run.spanContext().spanId).map((s) => s.name)).toEqual(['first', 'second'])
  } finally {
    await stop()
  }
})
