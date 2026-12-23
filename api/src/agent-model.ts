import type { AIMessage, BaseMessage, ToolMessage } from '@langchain/core/messages'
import { ChatOpenAI } from '@langchain/openai'
import { startActiveObservation } from '@langfuse/tracing'
import { z } from 'zod'
import type { CallModel } from './agent'
import { env } from './env'
import { LLMError, usageDetails } from './llm'
import { FINDINGS_NOTE } from './tools'

const ROLES: Record<string, string> = { human: 'user', ai: 'assistant' }

// Findings can repeat a paper word for word, so they stay here like the passages do.
function toTrace(message: BaseMessage) {
  const calls = (message as AIMessage).tool_calls ?? []
  const [content, findings] = message.text.split(FINDINGS_NOTE)
  return {
    role: ROLES[message.type] ?? message.type,
    content: findings === undefined ? content : `${content}${FINDINGS_NOTE} [not sent]`,
    ...(message.type === 'tool' && { tool_call_id: (message as ToolMessage).tool_call_id }),
    ...(calls.length > 0 && {
      tool_calls: calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } })),
    }),
  }
}

export const callModel: CallModel = (messages, options) =>
  startActiveObservation(options.mayUseTools ? 'search-or-answer' : 'answer-at-limit', async (generation) => {
    generation.update({ model: env.chatModel, input: messages.map(toTrace), metadata: { tools: options.tools.map((t) => t.name) } })
    const { message, cost } = await requestMessage(messages, options)
    const tokens = message.usage_metadata
    generation.update({
      output: toTrace(message),
      ...usageDetails({ prompt_tokens: tokens?.input_tokens, completion_tokens: tokens?.output_tokens, cost }),
    })
    return { message, cost }
  }, { asType: 'generation' })

const requestMessage: CallModel = async (messages, { tools, mayUseTools, signal }) => {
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
