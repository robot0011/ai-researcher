import { expect, test } from 'bun:test'
import { TASKS as API_TASKS } from '../../api/src/paper-tasks'
import { REVIEW_PAPERS as API_REVIEW_PAPERS } from '../../api/src/review'
import { MODES as API_MODES } from '../../api/src/route'
import { MODES, REVIEW_PAPERS, TASKS, autoChoice, isTask, taskProblem } from '../src/tasks'

test('has the same tasks and limits as the API', () => {
  const limits = (tasks: Record<string, { min: number; max: number }>) => Object.entries(tasks).map(([name, { min, max }]) => [name, min, max])
  expect(limits(TASKS)).toEqual(limits(Object.fromEntries(Object.entries(API_TASKS).map(([name, t]) => [name, t.papers]))))
  expect(REVIEW_PAPERS).toEqual(API_REVIEW_PAPERS)
})

test('says why a task cannot start', () => {
  expect(taskProblem('compare', 1, 'CRAG and RAG')).toBe('Pick at least 2 papers')
  expect(taskProblem('gaps', 0, 'agents')).toBe('Pick at least 1 paper')
  expect(taskProblem('compare', 6, '')).toBe('Pick at most 5 papers (6 picked)')
  expect(taskProblem('compare', 5, '')).toBeNull()
  expect(taskProblem('compare', 0, 'CRAG and RAG')).toBeNull()
  expect(taskProblem('compare', 0, ' ')).toBe('Name what to compare, or pick 2 to 5 papers')
  expect([isTask('gaps'), isTask('agent')]).toEqual([true, false])
})

test('has every mode that Auto can choose, and Plan, which only the user can', () => {
  // Only Auto chooses to chat, so there is no button for it.
  expect(MODES.map((m) => m.id).sort()).toEqual([...Object.keys(API_MODES).filter((mode) => mode !== 'chat'), 'auto', 'plan'].sort() as never)
  expect(autoChoice([{ id: 'route', tool: 'choose_mode', input: 'chat', found: 1, added: 1 }])).toBe('Chat')
  const corrected = ['chat', 'agent'].map((input) => ({ id: input, tool: 'choose_mode', input, found: 1, added: 1 }))
  expect(autoChoice(corrected)).toBe('Agent')
  // Saved chats still name the mode that is gone.
  expect(autoChoice([{ id: 'route', tool: 'choose_mode', input: 'quick', found: 1, added: 1 }])).toBe('Quick')
  const step = { id: 'route', tool: 'choose_mode', input: 'gaps', found: 1, added: 1 }
  expect(autoChoice([step, { id: 'a', tool: 'read_paper', input: 'A paper' }])).toBe('Gaps')
  expect(autoChoice([{ id: 'a', tool: 'read_paper', input: 'A paper' }])).toBeNull()
})
