import { expect, test } from 'bun:test'
import { AIMessage, type BaseMessage } from '@langchain/core/messages'
import { type AgentEvent, runAgent } from '../src/agent'
import { toHistory } from '../src/follow-up'
import { type KnownFact, extractFacts, rankFacts } from '../src/graph-memory'
import { LLMError } from '../src/llm'

const fact = (id: number, subject: string, object: string, text: string, embedding = [0, 1]): KnownFact => ({
  id, uid: `fact_${id}`, subject, relation: 'USES', object, text, embedding, validAt: new Date('2026-12-01'), invalidAt: null, fromNote: false, chatUid: null,
})
const today = new Date('2026-12-30T10:00:00Z')
const extract = (text: string, facts: object[], known: KnownFact[] = []) =>
  extractFacts({ text, known, today, generate: async () => ({ text: JSON.stringify({ facts }), cost: 0.001 }) })
const found = { subject: 'User', relation: 'uses', object: 'PopQA', fact: 'The user uses PopQA', quote: 'aku pakai PopQA', since: null, replaces: [] }

test('keeps a fact only if the message says it', async () => {
  const { facts } = await extract('Sekarang aku pakai PopQA', [found, { ...found, object: 'NQ', quote: 'aku pakai NQ' }, { ...found, quote: '' }, { subject: 'User' }])
  expect(facts).toEqual([{ subject: 'User', relation: 'USES', object: 'PopQA', text: 'The user uses PopQA', validAt: today, replaces: [] }])
})

test('ends only facts that it was shown, and does not store the same fact twice', async () => {
  const known = [fact(7, 'User', 'NQ', 'The user uses NQ'), fact(8, 'user', 'Pop-QA', 'The user uses PopQA')]
  expect((await extract('aku pakai PopQA', [found], known)).facts).toEqual([])
  const changed = { ...found, object: 'TriviaQA', quote: 'aku pakai TriviaQA', replaces: [1, 9] }
  expect((await extract('aku pakai TriviaQA', [changed], known)).facts).toMatchObject([{ object: 'TriviaQA', replaces: [7] }])
})

test('takes the date that the user gave, but none that is not a date or still to come', async () => {
  const since = async (value: string) => (await extract('aku pakai PopQA', [{ ...found, since: value }])).facts[0]?.validAt
  expect(await since('2026-11-02')).toEqual(new Date('2026-11-02'))
  expect(await since('November')).toEqual(today)
  expect(await since('2027-05-01')).toEqual(today)
})

test('asks once more when the reply cannot be read, and then fails', async () => {
  const replies = ['nonsense', JSON.stringify({ facts: [found] })]
  const generate = async () => ({ text: replies.shift() ?? 'nonsense', cost: 0.001 })
  expect(await extractFacts({ text: 'aku pakai PopQA', known: [], today, generate })).toMatchObject({ facts: [{ object: 'PopQA' }], cost: 0.002 })
  expect(extractFacts({ text: 'x', known: [], today, generate })).rejects.toThrow(LLMError)
})

test('finds facts by meaning, by words, and by a shared entity, but not by the user, who is in nearly all', () => {
  const facts = [
    fact(1, 'User', 'Thesis', 'The user writes a thesis', [1, 0]),
    fact(2, 'Thesis', 'June', 'The thesis is due in June', [-1, 0]),
    fact(3, 'User', 'Coffee', 'The user likes coffee', [-0.9, 0.1]),
    fact(4, 'User', 'PopQA', 'The user uses PopQA', [-0.8, 0.2]),
  ]
  const ids = (question: string, limit: number) => rankFacts(question, [1, 0], facts, limit).map((f) => f.id)
  expect(ids('What about popqa?', 2)).toEqual([1, 4])
  expect(ids('Which work?', 2)).toEqual([1, 2])
})

test('the agent gets the earlier turns of the chat as messages, and what it remembers', async () => {
  let seen: BaseMessage[] = []
  const events: AgentEvent[] = []
  for await (const event of runAgent({
    question: 'Shorter please', paperTitles: ['Paper'], tools: [], limits: { rounds: 3, cost: 1 },
    history: [{ question: 'What is CRAG?', answer: 'It corrects.' }],
    callModel: async (messages) => { seen = messages; return { message: new AIMessage('Corrects.'), cost: 0 } },
  })) events.push(event)
  expect(seen.map((m) => m.type)).toEqual(['system', 'human', 'ai', 'human'])
  expect(seen.slice(1, 3).map((m) => m.text)).toEqual(['What is CRAG?', 'It corrects.'])
  expect(events.at(-1)).toMatchObject({ content: 'Corrects.' })
})

test('keeps the last turns, without the source numbers of old answers, and knows when they hold private text', () => {
  const turn = (question: string, more: object = {}) => ({ question, answer: { role: 'assistant' as const, content: 'A [1][2, 3]. B', created_at: '', ...more } })
  const turns = Array.from({ length: 9 }, (_, i) => turn(`Q${i}`))
  expect(toHistory(turns).turns.map((t) => t.question)).toEqual(['Q3', 'Q4', 'Q5', 'Q6', 'Q7', 'Q8'])
  expect(toHistory(turns)).toMatchObject({ isPrivate: false, turns: Array(6).fill({ answer: 'A. B' }) })
  expect(toHistory([turn('Q', { content: 'x'.repeat(5000) })]).turns[0]?.answer.length).toBeLessThan(2100)
  for (const more of [{ task: 'compare' }, { kind: 'review' }, { steps: [{ id: 'a', tool: 'recall_memory' }] }]) expect(toHistory([turn('Q', more), ...turns]).isPrivate).toBe(true)
  for (const more of [{ kind: 'web' }, { kind: 'chat' }]) expect(toHistory([turn('Q', more)]).isPrivate).toBe(false)
})
