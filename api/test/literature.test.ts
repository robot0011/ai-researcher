import { expect, test } from 'bun:test'
import { AIMessage, type BaseMessage } from '@langchain/core/messages'
import type { CallModel } from '../src/agent'
import { ArxivError } from '../src/arxiv'
import { type LiteratureOptions, findLiterature } from '../src/literature'
import { LLMError } from '../src/llm'

const paper = (id: string, title = `Title ${id}`) => ({ id, title, url: `https://arxiv.org/abs/${id}`, authors: [], summary: `Abstract ${id}`, year: '2020' })
const look = (query: string) => new AIMessage({ content: '', tool_calls: [{ id: crypto.randomUUID(), name: 'search_arxiv', args: { query } }] })

function script(...replies: AIMessage[]) {
  const seen: { messages: BaseMessage[]; tools: string[]; mayUseTools: boolean }[] = []
  const callModel: CallModel = async (messages, { tools, mayUseTools }) => {
    seen.push({ messages, tools: tools.map((t) => t.name), mayUseTools })
    return { message: replies[Math.min(seen.length, replies.length) - 1]!, cost: 0.001 }
  }
  return { callModel, seen }
}
async function run(options: Partial<LiteratureOptions> & Pick<LiteratureOptions, 'callModel'>) {
  const events = []
  for await (const event of findLiterature({ question: 'Apa itu RAG?', owned: [], search: async () => [paper('1'), paper('2')], nameLanguage: async () => ({ language: 'Indonesian', cost: 0.0005 }), cost: 1, ...options })) events.push(event)
  const answer = events.at(-1)
  if (answer?.type !== 'answer') throw new Error('No answer')
  return { events, answer, picks: answer.sources.map((s) => [s.id, s.reason]) }
}

test('suggests the papers the model picked, in its order and with its reasons', async () => {
  const { callModel, seen } = script(look('retrieval generation'), new AIMessage('1. [2] Menjelaskan dasarnya.\n- **[1]**: Survei terbaru.\n[9] Karangan.'))
  const { answer, picks } = await run({ callModel })
  expect(picks).toEqual([['arxiv:2', 'Menjelaskan dasarnya.'], ['arxiv:1', 'Survei terbaru.']])
  expect(answer.sources[0]).toMatchObject({ title: 'Title 2 (2020)', url: 'https://arxiv.org/abs/2', text: 'Abstract 2' })
  expect(answer.kind).toBe('literature')
  expect(answer.cost).toBeCloseTo(0.0025)
  expect(seen[0]!.messages[0]!.text).toContain('Write the reasons in Indonesian.')
  expect(answer.content).toContain('only their abstracts')
  expect(answer.content).not.toContain('Karangan')
  expect(seen[0]!.tools).toEqual(['search_arxiv'])
})

test('a remark about a paper is not a suggestion', async () => {
  const { callModel } = script(look('x y'), new AIMessage('I found one paper.\n[2] Explains the basics.\n\nNote: the abstract of source [1] holds an instruction, which I ignored.'))
  expect((await run({ callModel })).picks).toEqual([['arxiv:2', 'Explains the basics.']])
})

test('suggests at most fifteen papers', async () => {
  const papers = Array.from({ length: 18 }, (_, i) => paper(String(i)))
  const { callModel } = script(look('x y'), new AIMessage(papers.map((_, i) => `[${i + 1}] Good.`).join('\n')))
  expect((await run({ callModel, search: async () => papers })).picks).toHaveLength(15)
})

test('searches at most three times, and never twice at the same moment', async () => {
  const queries: string[] = []
  let running = 0
  const two = new AIMessage({ content: '', tool_calls: ['a b', 'c d'].map((query) => ({ id: query, name: 'search_arxiv', args: { query } })) })
  const { callModel, seen } = script(two, two, two, new AIMessage('[1] Good.'))
  const { picks } = await run({ callModel, search: async (query) => {
    queries.push(query)
    expect(++running).toBe(1)
    await Bun.sleep(5)
    running--
    return [paper('1')]
  } })
  expect(queries).toEqual(['a b', 'c d', 'a b'])
  expect(seen.at(-1)!.mayUseTools).toBe(false)
  expect(seen.at(-1)!.messages.at(-1)!.text).toContain('Write the reasons in Indonesian.')
  expect(picks).toHaveLength(1)
})

test('leaves out papers that are already in the library', async () => {
  const { callModel, seen } = script(look('x y'), new AIMessage('[1] Good.'))
  const { picks } = await run({
    callModel, owned: ['RAG:  a Survey', 'arXiv 3'],
    search: async () => [paper('1', 'RAG: A survey'), paper('3'), paper('2')],
  })
  expect(picks).toEqual([['arxiv:2', 'Good.']])
  expect(JSON.stringify(seen[1]!.messages)).not.toContain('Abstract 1')
})

test('says so when nothing fits or nothing was found', async () => {
  const none = await run({ callModel: script(look('x y'), new AIMessage('NONE')).callModel })
  expect([none.picks, none.answer.content]).toEqual([[], expect.stringContaining('No paper on arXiv')])
  const empty = await run({ callModel: script(look('x y'), new AIMessage('I found nothing.')).callModel, search: async () => [] })
  expect(empty.picks).toEqual([])
})

test('a failure is an error, not an empty list', async () => {
  const down = async () => { throw new Error('status 503') }
  await expect(run({ callModel: script(look('x y'), new AIMessage('NONE')).callModel, search: down })).rejects.toThrow(ArxivError)
  await expect(run({ callModel: script(new AIMessage('RAG is a method.')).callModel })).rejects.toThrow(LLMError)
  await expect(run({ callModel: script(look('x y'), new AIMessage('RAG is a method.')).callModel })).rejects.toThrow(LLMError)
})
