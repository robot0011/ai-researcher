import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { serveSite } from '../src/site'

let root = ''
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'site-'))
  await mkdir(join(root, 'dist/assets'), { recursive: true })
  await Bun.write(join(root, 'dist/index.html'), '<h1>Home</h1>')
  await Bun.write(join(root, 'dist/assets/app-1a2b.js'), 'let a')
  await Bun.write(join(root, 'secret.txt'), 'secret')
})
afterAll(() => rm(root, { recursive: true }))

const get = async (path: string) => {
  const site = await serveSite(join(root, 'dist'))
  return site.handle(new Request(`http://localhost${path}`))
}

test('serves the page and its files', async () => {
  const page = await get('/')
  expect(await page.text()).toBe('<h1>Home</h1>')
  expect(page.headers.get('content-type')).toContain('text/html')
  const script = await get('/assets/app-1a2b.js')
  expect(await script.text()).toBe('let a')
  expect(script.headers.get('content-type')).toContain('javascript')
})

test('serves nothing outside the folder', async () => {
  for (const path of ['/missing.js', '/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/assets']) {
    expect((await get(path)).status).toBe(404)
  }
})

test('refuses a folder without a page', async () => {
  await expect(serveSite(join(root, 'dist/assets'))).rejects.toThrow('index.html')
})
