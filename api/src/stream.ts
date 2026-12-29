// The server closes a connection that is silent for 150 seconds (`index.ts`), and one model call can take longer.
const KEEP_ALIVE_MS = 30_000

/** Sends one JSON object per line, and an empty line while nothing happens. */
export function streamLines(request: Request, run: (signal: AbortSignal) => AsyncGenerator<object>, describe: (error: unknown) => string, keepAliveMs = KEEP_ALIVE_MS): Response {
  const stop = new AbortController()
  const signal = AbortSignal.any([request.signal, stop.signal])
  const events = run(signal)
  const encoder = new TextEncoder()
  let keepAlive: ReturnType<typeof setInterval>
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: object) => controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`))
      keepAlive = setInterval(() => controller.enqueue(encoder.encode('\n')), keepAliveMs)
      try {
        for await (const event of events) send(event)
      } catch (error) {
        // The reader is gone, so there is nobody to tell.
        if (signal.aborted) return
        console.error(error)
        // The status line is already sent, so the failure travels as an event.
        send({ type: 'error', detail: describe(error) })
      } finally {
        clearInterval(keepAlive)
      }
      controller.close()
    },
    // Closing the page stops the agent, and with it the spending.
    cancel: () => {
      clearInterval(keepAlive)
      stop.abort()
    },
  })
  return new Response(stream, { headers: { 'content-type': 'application/x-ndjson' } })
}
