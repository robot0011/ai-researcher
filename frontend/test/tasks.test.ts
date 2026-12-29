import { expect, test } from 'bun:test'
import { TASKS as API_TASKS } from '../../api/src/paper-tasks'
import { REVIEW_PAPERS as API_REVIEW_PAPERS } from '../../api/src/review'
import { MODES as API_MODES } from '../../api/src/route'
import { MODES, TASKS, answeredBy, defaultRequest, openGaps, openTool, plainGap, taskProblem } from '../src/tasks'

test('has the same tasks and limits as the API', () => {
  const limits = (tasks: Record<string, { min: number; max: number }>) => Object.entries(tasks).map(([name, { min, max }]) => [name, min, max])
  expect(limits(TASKS)).toEqual(limits({ ...Object.fromEntries(Object.entries(API_TASKS).map(([name, t]) => [name, t.papers])), proposal: { min: 0, max: 0 }, review: API_REVIEW_PAPERS }))
})

test('says why a task cannot start', () => {
  expect(taskProblem('compare', 1, 'CRAG and RAG')).toBe('Pick at least 2 papers')
  expect(taskProblem('gaps', 0, 'agents')).toBe('Pick at least 1 paper')
  expect(taskProblem('compare', 6, '')).toBe('Pick at most 5 papers (6 picked)')
  expect(taskProblem('compare', 5, '')).toBeNull()
  expect(taskProblem('compare', 0, 'CRAG and RAG')).toBeNull()
  expect(taskProblem('compare', 0, ' ')).toBe('Name what to compare, or pick 2 to 5 papers')
  expect(taskProblem('review', 3, ' ')).toBe('Name the topic')
  expect(taskProblem('review', 1, 'agents')).toBe('Pick at least 2 papers')
  expect(taskProblem('review', 3, 'agents')).toBeNull()
})

test('names the papers when the user types nothing', () => {
  const titles = ['Self-Refine: Iterative Refinement', 'Reflexion: Language Agents', 'A Survey', 'ReAct']
  expect(defaultRequest('compare', titles.slice(0, 2))).toBe('Compare Self-Refine and Reflexion')
  expect(defaultRequest('gaps', titles.slice(0, 1))).toBe('Find research gaps in Self-Refine')
  expect(defaultRequest('gaps', titles)).toBe('Find research gaps in Self-Refine, Reflexion and 2 more papers')
})

test('opens a tool with the papers that fit it', () => {
  const form = { tool: 'gaps' as const, text: 'agents', paper_uids: ['a', 'b'], file_uids: [] }
  const all = (count: number) => Array.from({ length: count }, (_, i) => `p${i}`)
  expect(openTool(form, 'compare', all(20))).toEqual({ ...form, tool: 'compare' })
  expect(openTool({ ...form, paper_uids: all(6) }, 'compare', all(20)).paper_uids).toEqual([])
  expect(openTool({ ...form, paper_uids: [] }, 'review', all(20)).paper_uids).toHaveLength(20)
  expect(openTool({ ...form, paper_uids: [] }, 'review', all(21)).paper_uids).toEqual([])
})

test('offers the open gaps of a file, and not those that were edited or are done', () => {
  const block = (text: string, by_hand = false) => ({ text, by_hand })
  const gap = '**Cats.** Nobody asked cats. [1][2]'
  const file = { blocks: [block('### Still open'), block(`1. ${gap} · 2 papers\n   - Partly done in X: a. [3] Still missing: b`), block('2. **Dogs.** Mine.', true), block('### Ideas to try'), block('1. **Birds.** Try.')] }
  expect(openGaps(file)).toEqual([gap])
  expect(plainGap(gap)).toBe('Cats. Nobody asked cats.')
})

test('a gap that was picked does not stay in the form of another tool', () => {
  const form = { tool: 'proposal' as const, text: '**Cats.** [1]', paper_uids: [], file_uids: ['f'] }
  expect(openTool(form, 'compare', [])).toEqual({ ...form, tool: 'compare', text: '', file_uids: [] })
  expect(openTool(form, 'proposal', [])).toEqual(form)
  expect(taskProblem('proposal', 0, ' ')).toBe('Pick a gap or write your idea')
})

test('has every mode that Auto can choose, and Plan, which only the user can', () => {
  // Only Auto chooses to chat, so there is no button for it.
  expect([...MODES.map((m) => m.id), ...Object.keys(TASKS)].sort()).toEqual([...Object.keys(API_MODES).filter((mode) => mode !== 'chat'), 'auto', 'plan', 'proposal'].sort() as never)
  expect(answeredBy([{ id: 'route', tool: 'choose_mode', input: 'chat', found: 1, added: 1 }])).toBe('Auto chose Chat')
  const corrected = ['chat', 'agent'].map((input) => ({ id: input, tool: 'choose_mode', input, found: 1, added: 1 }))
  expect(answeredBy(corrected)).toBe('Auto chose Agent')
  // Saved chats still name the mode that is gone.
  expect(answeredBy([{ id: 'route', tool: 'choose_mode', input: 'quick', found: 1, added: 1 }])).toBe('Auto chose Quick')
  const step = { id: 'route', tool: 'choose_mode', input: 'gaps', found: 1, added: 1 }
  expect(answeredBy([step, { id: 'a', tool: 'read_paper', input: 'A paper' }])).toBe('Auto chose Gaps')
  expect(answeredBy([{ id: 'a', tool: 'read_paper', input: 'A paper' }])).toBeNull()
  // A plan can take over from the agent, also when the user chose the agent.
  const plan = { id: 'plan', tool: 'make_plan', input: 'Q?', found: 1, added: 1 }
  expect(answeredBy([{ ...step, input: 'agent' }, plan])).toBe('Auto chose Agent, then Plan')
  expect(answeredBy([{ id: 'first-0', tool: 'search_papers', input: 'Q?' }, plan])).toBe('Used a plan')
})
