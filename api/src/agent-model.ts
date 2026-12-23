import { ChatOpenAI } from '@langchain/openai'
import { z } from 'zod'
import type { CallModel } from './agent'
import { env } from './env'
import { LLMError } from './llm'

export const callModel: CallModel = async (messages, { tools, mayUseTools, signal }) => {
  const model = new ChatOpenAI({
    model: env.chatModel,
    apiKey: env.openRouterKey,
    configuration: { baseURL: env.openRouterUrl },
    timeout: 60_000,
    maxRetries: 1,
    __includeRawResponse: true,
    modelKwargs: { reasoning: { enabled: false } },
  }).bindTools(
    tools.map((tool) => ({
      type: 'function' as const,
      function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.schema) },
    })),
    { tool_choice: mayUseTools ? 'auto' : 'none' },
  )
  try {
    const message = await model.invoke(messages, { signal })
    // OpenRouter reports the price of each call. LangChain does not pass it on, so read the raw response.
    const raw = message.additional_kwargs.__raw_response as { usage?: { cost?: number } } | undefined
    const cost = raw?.usage?.cost
    if (cost === undefined) throw new LLMError('The price of a model call is unknown, so the cost limit cannot be kept.')
    delete message.additional_kwargs.__raw_response
    return { message, cost }
  } catch (error) {
    if (signal?.aborted || error instanceof LLMError) throw error
    throw new LLMError(`Language model request failed: ${error instanceof Error ? error.message : error}`)
  }
}
