import { expect, test } from 'bun:test'
import { AIMessage } from '@langchain/core/messages'
import { type AgentEvent, runAgent } from '../src/agent'
import { notesAbout } from '../src/memory'
import { hideNotes } from '../src/tools'

test('finds notes by their words', () => {
  const notes = [{ text: 'I like dpr' }, { text: 'Other' }]
  expect(notesAbout(notes, 'DPR')).toEqual(notes.slice(0, 1))
})

test('keeps notes out of the traces', () => {
  expect(hideNotes('Found again: [1]\n\nWhat the user saved:\n- my idea')).toBe('Found again: [1]\n\nWhat the user saved: [not sent]')
  expect(hideNotes('Nothing found.')).toBe('Nothing found.')
})

test('a tool can report what it found without making it a source', async () => {
  const replies = [new AIMessage({ content: '', tool_calls: [{ id: 'a', name: 'recall_memory', args: {} }] }), new AIMessage('Your note says so [1].')]
  const { z } = await import('zod')
  const events: AgentEvent[] = []
  const tool = { name: 'recall_memory', description: '', schema: z.object({}), run: async () => ({ sources: [], found: 3, note: 'What the user saved: x' }) }
  for await (const event of runAgent({
    question: 'What did I note?', paperTitles: [], tools: [tool], limits: { rounds: 3, cost: 1 },
    callModel: async () => ({ message: replies.shift()!, cost: 0 }),
  })) events.push(event)
  expect(events[1]).toEqual({ type: 'results', results: [{ id: 'a', found: 3, added: 0, error: undefined }] })
  expect(events[2]).toMatchObject({ content: 'Your note says so.', sources: [] })
})
