import type { AIMessage, BaseMessage, ToolMessage } from '@langchain/core/messages'
import { ChatOpenAI } from '@langchain/openai'
import { startActiveObservation } from '@langfuse/tracing'
import { z } from 'zod'
import type { CallModel } from './agent'
import { env } from './env'
import { LLMError, chatFetch, preferCheapest, usageDetails } from './llm'
import { MEMORY_NOTE, NOT_SENT, hideNotes } from './tools'

const metadataOf = (message: BaseMessage) => message.response_metadata as { earlier?: boolean; private?: boolean }
const ROLES: Record<string, string> = { human: 'user', ai: 'assistant' }

// Findings can repeat a paper word for word, so they stay here like the passages do.
// What the model writes after it read the notes of the user can repeat them, so then its words and searches stay here too.
// Earlier turns are in their own traces already, as far as they may be.
function toTrace(message: BaseMessage, afterNotes = false) {
  if (metadataOf(message).earlier) return { role: ROLES[message.type] ?? message.type, content: NOT_SENT }
  const isReply = message.type === 'ai' && afterNotes
  const calls = (message as AIMessage).tool_calls ?? []
  return {
    role: ROLES[message.type] ?? message.type,
    content: isReply && message.text ? NOT_SENT : hideNotes(message.text),
    ...(message.type === 'tool' && { tool_call_id: (message as ToolMessage).tool_call_id }),
    ...(calls.length > 0 && {
      tool_calls: calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: isReply ? NOT_SENT : JSON.stringify(c.args) } })),
    }),
  }
}

export const callModel: CallModel = (messages, options) =>
  startActiveObservation(options.mayUseTools ? 'search-or-answer' : 'answer-at-limit', async (generation) => {
    const readNotes = messages.findIndex((m) => metadataOf(m).private || m.text.includes(MEMORY_NOTE))
    generation.update({ model: env.chatModel, input: messages.map((m, i) => toTrace(m, readNotes >= 0 && i > readNotes)), metadata: { tools: options.tools.map((t) => t.name) } })
    const { message, cost } = await requestMessage(messages, options)
    const tokens = message.usage_metadata
    generation.update({
      output: toTrace(message, readNotes >= 0),
      ...usageDetails({ prompt_tokens: tokens?.input_tokens, completion_tokens: tokens?.output_tokens, cost }),
    })
    return { message, cost }
  }, { asType: 'generation' })

const requestMessage: CallModel = async (messages, { tools, mayUseTools, signal }) => {
  const model = new ChatOpenAI({
    model: env.chatModel,
    apiKey: env.chatKey,
    configuration: { baseURL: env.chatUrl, fetch: chatFetch },
    timeout: 60_000,
    maxRetries: 1,
    __includeRawResponse: true,
    modelKwargs: { reasoning: { enabled: false }, ...preferCheapest(env.chatUrl, env.chatModel) },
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
    // Another provider may not report one. Then only the limit on rounds stops the agent.
    const cost = raw?.usage?.cost ?? (env.chatUrl === env.openRouterUrl ? undefined : 0)
    if (cost === undefined) throw new LLMError('The price of a model call is unknown, so the cost limit cannot be kept.')
    delete message.additional_kwargs.__raw_response
    return { message, cost }
  } catch (error) {
    if (signal?.aborted || error instanceof LLMError) throw error
    throw new LLMError(`Language model request failed: ${error instanceof Error ? error.message : error}`)
  }
}
