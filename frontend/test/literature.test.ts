import { expect, test } from 'bun:test'
import { askedBefore, findInLibrary, literatureOffer } from '../src/literature.ts'
import type { ChatMessage, Citation, Paper } from '../src/types.ts'

const answer = (content: string, more: Partial<ChatMessage> = {}): ChatMessage => ({
  role: 'assistant', content, created_at: '', citations: [{ number: 1, chunk_uid: 'c', text: '' }], ...more,
})
const paper = (paper_uid: string, title: string, status: Paper['status'] = 'indexed') => ({ paper_uid, title, status }) as Paper
const suggestion: Citation = { number: 1, chunk_uid: 'arxiv:2005.11401v4', title: 'RAG: for NLP (2020)', text: '', reason: 'Good' }

test('offers arXiv under an answer, and more clearly when nothing was cited', () => {
  expect(literatureOffer(answer('Yes [1].'))).toBe('available')
  expect(literatureOffer(answer('The sources do not say.'))).toBe('suggested')
  expect(literatureOffer(answer('Only about cats [1].', { missing: true }))).toBe('suggested')
  expect(literatureOffer(answer('You use PopQA.', { steps: [{ id: 'memory', tool: 'recall_facts', input: '', found: 1 }], missing: false }))).toBe('available')
  expect(literatureOffer(answer('Error: no credits', { citations: undefined }))).toBeNull()
  expect(literatureOffer(answer('Papers', { kind: 'literature' }))).toBeNull()
  expect(literatureOffer(answer('ROS is [1].', { kind: 'web', missing: true }))).toBe('suggested')
  expect(literatureOffer(answer('Hi!', { kind: 'chat', citations: [] }))).toBeNull()
  expect(literatureOffer({ role: 'user', content: 'Q?', created_at: '' })).toBeNull()
})

test('a question can be asked again only if the library was asked before', () => {
  const user = (content: string): ChatMessage => ({ role: 'user', content, created_at: '' })
  const papers = answer('Papers', { kind: 'literature' })
  expect(askedBefore([user('What is RAG?'), answer('Not here.'), user('What is RAG?'), papers], 3)).toBe(true)
  expect(askedBefore([user('What is RAG?'), answer('Not here.'), user('Find papers on RAG'), papers], 3)).toBe(false)
  expect(askedBefore([user('Find papers on RAG'), papers], 1)).toBe(false)
  expect(askedBefore([user('Find papers on RAG'), papers, user('Find papers on RAG'), papers], 3)).toBe(false)
})

test('recognises a suggested paper in the library while it is read, and after', () => {
  expect(findInLibrary(suggestion, [paper('a', 'Other')], {})).toBeUndefined()
  expect(findInLibrary(suggestion, [paper('a', 'arXiv 2005.11401v4', 'processing')], {})?.paper_uid).toBe('a')
  expect(findInLibrary(suggestion, [paper('a', 'RAG for NLP')], {})?.paper_uid).toBe('a')
  expect(findInLibrary(suggestion, [paper('a', 'A title read wrongly')], { 'arxiv:2005.11401v4': 'a' })?.paper_uid).toBe('a')
})
