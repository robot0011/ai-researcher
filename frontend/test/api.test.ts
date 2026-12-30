import { expect, test } from 'bun:test'
import { readUntil } from '../src/api.ts'

const respond = (start: (controller: ReadableStreamDefaultController<Uint8Array>) => void) => new Response(new ReadableStream({ start }))
const line = (text: string) => new TextEncoder().encode(`${text}\n`)
const read = (res: Response) => readUntil(res, () => {}, (event) => (event.type === 'answer' ? event.content : null), 50)

test('stops waiting when the server died and nobody closed the connection', async () => {
  expect(read(respond((c) => c.enqueue(line('{"type":"calls","calls":[]}'))))).rejects.toThrow('stopped responding')
})

test('waits as long as the server says that it still works', async () => {
  const slow = respond(async (c) => {
    for (let i = 0; i < 5; i++) {
      await Bun.sleep(25)
      c.enqueue(line(''))
    }
    c.enqueue(line('{"type":"answer","content":"Done"}'))
  })
  expect(await read(slow)).toBe('Done')
})
