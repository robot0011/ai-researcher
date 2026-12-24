import { join } from 'node:path'
import { Glob } from 'bun'
import { Elysia, status } from 'elysia'

/** Serves the built frontend. Only files that exist at the start can be asked for, so no path leads outside the folder. */
export async function serveSite(folder: string) {
  const files = new Map<string, string>()
  for await (const name of new Glob('**/*').scan(folder)) files.set(`/${name.replaceAll('\\', '/')}`, join(folder, name))
  const page = files.get('/index.html')
  if (!page) throw new Error(`${folder} has no index.html. Build the frontend first: bun run build`)
  files.set('/', page)

  return new Elysia().get('/*', ({ path }) => {
    const name = files.get(path)
    if (!name) return status(404, { detail: 'Not found' })
    const file = Bun.file(name)
    return new Response(file, { headers: { 'content-type': file.type } })
  }, { detail: { hide: true } })
}
