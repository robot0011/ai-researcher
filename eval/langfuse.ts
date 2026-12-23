// Sends the recorded evaluation to Langfuse, one experiment per mode. The evaluation itself works without it.
import { LangfuseClient } from '@langfuse/client'
import { LangfuseSpanProcessor } from '@langfuse/otel'
import { startObservation } from '@langfuse/tracing'
import { DiagLogLevel, context, diag, propagation, trace } from '@opentelemetry/api'
import { resourceFromAttributes } from '@opentelemetry/resources'
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node'
import type { Judged, Verdict } from './judge'
import type { Question } from './score'

const DATASET = 'research-papers'
const POINTS = { correct: 1, partial: 0.5, wrong: 0, failed: 0 }

export interface Account {
  publicKey: string
  secretKey: string
  baseUrl: string
}

export function toScores(row: Judged, human?: Verdict) {
  return [
    { name: 'correctness', value: POINTS[row.verdict], comment: `${row.verdict}: ${row.reason}` },
    { name: 'seconds', value: row.seconds },
    ...(row.cites === null ? [] : [{ name: 'cites_evidence', value: row.cites ? 1 : 0 }]),
    ...(human ? [{ name: 'human_correctness', value: POINTS[human], comment: human }] : []),
  ]
}

// Rebuilds the recorded run as a trace. Passages stay here: only their paper and page are sent.
function replay(row: Judged, model: string): string {
  const now = Date.now()
  const start = new Date(now - row.seconds * 1000)
  for (const step of row.steps ?? []) {
    const from = new Date(start.getTime() + step.start * 1000)
    const result = step.error ?? `${step.found} found, ${step.added} new`
    startObservation(step.tool, { input: step.input, output: result, level: step.error ? 'WARNING' : 'DEFAULT' }, { asType: 'tool', startTime: from })
      .end(new Date(start.getTime() + step.end * 1000))
  }
  startObservation(
    'answer',
    {
      model,
      output: row.content,
      costDetails: { total: row.cost },
      metadata: { sources: row.sources.map((s) => `${s.paper} p.${s.page}`) },
      ...(row.error && { level: 'ERROR' as const, statusMessage: row.error }),
    },
    { asType: 'generation', startTime: start },
  ).end(new Date(now))
  return row.content
}

export async function sendToLangfuse(
  account: Account,
  { questions, rows, human = {}, model, label }: {
    questions: Question[]
    rows: Judged[]
    human?: Record<string, Verdict>
    model: string
    label: string
  },
): Promise<{ mode: string; url?: string }[]> {
  // The SDK logs a failed delivery and carries on, so listen to its log and fail at the end.
  const problems: string[] = []
  const realError = console.error
  console.error = (...parts: unknown[]) => void problems.push(parts.map(String).join(' '))
  const note = (...parts: unknown[]) => console.error(...parts)
  diag.setLogger({ error: note, warn: () => {}, info: () => {}, debug: () => {}, verbose: () => {} }, { logLevel: DiagLogLevel.ERROR, suppressOverrideMessage: true })

  const provider = new NodeTracerProvider({ resource: resourceFromAttributes({ 'service.name': 'ai-researcher-eval' }), spanProcessors: [new LangfuseSpanProcessor(account)] })
  provider.register()
  const client = new LangfuseClient(account)
  try {
    await client.api.projects.get() // Stops here when the keys or the address are wrong.
    await client.api.datasets.create({ name: DATASET, description: 'Questions about three public papers, with checked answers' })
    for (const q of questions) {
      await client.api.datasetItems.create({
        datasetName: DATASET, id: `${DATASET}-${q.id}`, input: q.question, expectedOutput: q.answer, metadata: { question: q.id, language: q.language },
      })
    }
    const { items } = await client.dataset.get(DATASET)

    const sent: { mode: string; url?: string }[] = []
    for (const [mode, answers] of Map.groupBy(rows, (r) => r.mode)) {
      const queue = answers.map((row) => {
        const item = items.find((i) => i.id === `${DATASET}-${row.id}`)
        if (!item) throw new Error(`Langfuse has no question ${row.id}.`)
        return { ...item, metadata: { question: row.id, answer: row.key } }
      })
      const byKey = new Map(answers.map((row) => [row.key, row]))
      const find = (metadata: unknown) => byKey.get((metadata as { answer: string }).answer)!
      const result = await client.experiment.run({
        name: mode,
        runName: `${mode} (${label})`,
        metadata: { mode, model },
        data: queue,
        task: async (item) => replay(find(item.metadata), model),
        evaluators: [async ({ metadata }) => {
          const row = find(metadata)
          return toScores(row, human[row.key])
        }],
        maxConcurrency: 10,
      })
      if (result.itemResults.length !== answers.length) {
        throw new Error(`Only ${result.itemResults.length} of ${answers.length} answers of "${mode}" were recorded.`)
      }
      sent.push({ mode, url: result.experimentUrl })
    }
    await provider.forceFlush()
    await client.flush()
    if (problems.length > 0) throw new Error(`Langfuse did not accept everything:\n${[...new Set(problems)].slice(0, 5).join('\n')}`)
    return sent
  } finally {
    console.error = realError
    await provider.shutdown().catch(() => {}) // Already reported by the flush above.
    for (const api of [trace, context, propagation, diag]) api.disable()
  }
}

if (import.meta.main) {
  const setting = (name: string) => {
    const value = process.env[name]
    if (!value) throw new Error(`${name} is empty. Set it in .env.`)
    return value
  }
  const account = {
    publicKey: setting('LANGFUSE_PUBLIC_KEY'),
    secretKey: setting('LANGFUSE_SECRET_KEY'),
    baseUrl: setting('LANGFUSE_BASE_URL'),
  }
  const file = (name: string) => Bun.file(new URL(name, import.meta.url))
  const questions: Question[] = [...(await file('dataset.json').json()), ...(await file('dataset-multi.json').json())]
  const rows: Judged[] = await file('results/judged.json').json()
  const grades = file('human-grades.json')
  const { env } = await import('../api/src/env')

  const sent = await sendToLangfuse(account, {
    questions,
    rows,
    human: (await grades.exists()) ? await grades.json() : {},
    model: env.chatModel,
    label: new Date().toISOString().slice(0, 16).replace('T', ' '), // Sending twice makes a new experiment, not double counts.
  })
  console.log(`${rows.length} answers sent`)
  for (const { mode, url } of sent) console.log(`  ${mode}: ${url ?? 'no link'}`)
}
