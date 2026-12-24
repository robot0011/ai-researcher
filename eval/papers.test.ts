import { expect, test } from 'bun:test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cachedFetch } from './papers'

test('pays for the same request once, and never keeps a failure', async () => {
  let calls = 0
  let status = 500
  const paid = async () => Response.json({ usage: { cost: 0.5 }, calls: ++calls }, { status })
  const { fetch, spent } = cachedFetch(paid, await mkdtemp(join(tmpdir(), 'cache-')))
  const ask = async (body: string) => (await fetch('https://example.test/chat', { method: 'POST', body })).json()

  await ask('a')
  status = 200
  expect(await ask('a')).toMatchObject({ calls: 2 })
  expect(await ask('a')).toMatchObject({ calls: 2 })
  expect(await ask('b')).toMatchObject({ calls: 3 })
  expect(spent()).toBe(1)
})
