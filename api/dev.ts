// Starts Postgres, Qdrant, Neo4j, RustFS, the API and the frontend together. Ctrl+C stops all of them.
import { fileURLToPath } from 'node:url'
import { env } from './src/env'

const root = fileURLToPath(new URL('..', import.meta.url))
const run = (cmd: string[], extra: { cwd?: string; env?: Record<string, string | undefined> } = {}) =>
  Bun.spawn(cmd, { cwd: root, stdio: ['inherit', 'inherit', 'inherit'], ...extra })

// WSL shuts down when nothing is attached to it, so compose stays in the foreground.
const docker = process.platform === 'win32' ? ['wsl.exe', '-e', 'docker'] : ['docker']
const children = [run([...docker, 'compose', 'up', 'db', 'vectors', 'graph', 'files'])]
const stop = () => { for (const child of children) child.kill() }
process.on('SIGINT', stop)
process.on('SIGTERM', stop)

const ready = async () => {
  const check = Bun.spawn(
    [...docker, 'inspect', '-f', '{{.State.Health.Status}}', 'ai_researcher_db', 'ai_researcher_vectors', 'ai_researcher_graph', 'ai_researcher_files'],
    { stdio: ['ignore', 'pipe', 'ignore'] },
  )
  const states = (await new Response(check.stdout).text()).trim().split(/\s+/)
  return states.length === 4 && states.every((state) => state === 'healthy')
}
const deadline = Date.now() + 90_000
while (!(await ready())) {
  if (Date.now() > deadline || children[0]?.exitCode != null) {
    stop()
    throw new Error('The databases did not start. Check that Docker works: wsl docker ps')
  }
  await Bun.sleep(1000)
}

children.push(run([process.execPath, '--watch', 'api/src/index.ts']))
children.push(run([process.execPath, 'run', 'dev'], { cwd: `${root}/frontend`, env: { ...process.env, API_TARGET: `http://127.0.0.1:${env.port}` } }))
await Promise.race(children.map((child) => child.exited))
stop()
