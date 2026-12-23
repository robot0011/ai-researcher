import { LangfuseSpanProcessor } from '@langfuse/otel'
import { type LangfuseAgent, startObservation } from '@langfuse/tracing'
import { DiagLogLevel, context, diag, propagation, trace } from '@opentelemetry/api'
import { resourceFromAttributes } from '@opentelemetry/resources'
import type { SpanExporter } from '@opentelemetry/sdk-trace-base'
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node'

export interface TracingAccount {
  publicKey: string
  secretKey: string
  baseUrl: string
}

/** Null when tracing is off. Until startTracing runs, every observation in the code does nothing. */
export function tracingAccount(): TracingAccount | null {
  const { LANGFUSE_PUBLIC_KEY: publicKey, LANGFUSE_SECRET_KEY: secretKey, LANGFUSE_BASE_URL: baseUrl } = process.env
  if (!publicKey && !secretKey) return null
  if (!publicKey) throw new Error('LANGFUSE_PUBLIC_KEY is empty, but LANGFUSE_SECRET_KEY is set.')
  if (!secretKey) throw new Error('LANGFUSE_SECRET_KEY is empty, but LANGFUSE_PUBLIC_KEY is set.')
  // Without an address the SDK would send to the European server, whatever the region of the keys.
  if (!baseUrl) throw new Error('LANGFUSE_BASE_URL is empty, but the Langfuse keys are set.')
  return { publicKey, secretKey, baseUrl }
}

/** Papers are private: Langfuse gets the number, title and page of a source, never its text. */
export const hidePassages = (data: string) => data.replace(/(<source [^>]*>)[\s\S]*?(<\/source>)/g, '$1[text not sent]$2')

/** Returns a function that sends what is left and stops. */
export function startTracing(account: TracingAccount, exporter?: SpanExporter): () => Promise<void> {
  // A failed delivery must not break an answer, but it has to be visible.
  const report = (...parts: unknown[]) => console.error('Langfuse:', ...parts)
  const quiet = () => {}
  diag.setLogger({ error: report, warn: quiet, info: quiet, debug: quiet, verbose: quiet }, { logLevel: DiagLogLevel.ERROR, suppressOverrideMessage: true })

  const processor = new LangfuseSpanProcessor({
    ...account,
    exporter,
    environment: process.env.LANGFUSE_TRACING_ENVIRONMENT || 'development',
    flushInterval: 1,
    mask: ({ data }) => (typeof data === 'string' ? hidePassages(data) : data),
  })
  // The default name is the path of the program, which contains the name of the computer's user.
  const resource = resourceFromAttributes({ 'service.name': 'ai-researcher-api' })
  const provider = new NodeTracerProvider({ resource, spanProcessors: [processor] })
  provider.register()
  return async () => {
    await provider.shutdown().catch(report)
    for (const api of [trace, context, propagation, diag]) api.disable()
  }
}

export const describeSources = (sources: { title: string; page?: number; url?: string; score?: number }[]) =>
  sources.map((s) => ({ source: s.page ? `${s.title} p.${s.page}` : `${s.title} ${s.url ?? ''}`, score: s.score }))

/** Records a stream as one agent run. A generator resumes in its caller's context, so each step is put back inside the run. */
export async function* observeAgent<T>(
  name: string,
  attributes: Parameters<LangfuseAgent['update']>[0],
  signal: AbortSignal | undefined,
  run: (agent: LangfuseAgent) => AsyncGenerator<T>,
): AsyncGenerator<T> {
  const agent = startObservation(name, attributes, { asType: 'agent' })
  const inside = trace.setSpan(context.active(), agent.otelSpan)
  const events = run(agent)
  try {
    while (true) {
      const next = await context.with(inside, () => events.next())
      if (next.done) return
      yield next.value
    }
  } catch (error) {
    if (signal?.aborted) agent.update({ level: 'WARNING', statusMessage: 'Stopped: the reader left.' })
    else agent.update({ level: 'ERROR', statusMessage: error instanceof Error ? error.message : String(error) })
    throw error
  } finally {
    await context.with(inside, () => events.return(undefined))
    agent.end()
  }
}
