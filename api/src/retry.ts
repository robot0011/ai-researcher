import { LLMError } from './llm'

/** Broken JSON and a slow reply are usually one-offs, so they get one more try. */
export async function retryOnce<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof LLMError || (error instanceof Error && error.name === 'TimeoutError')) return run()
    throw error
  }
}
