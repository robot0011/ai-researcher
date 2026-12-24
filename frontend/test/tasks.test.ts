import { expect, test } from 'bun:test'
import { TASKS as API_TASKS } from '../../api/src/paper-tasks'
import { MODES as API_MODES } from '../../api/src/route'
import { MODES, TASKS, autoChoice, isTask, taskProblem } from '../src/tasks'

test('has the same tasks and limits as the API', () => {
  const limits = (tasks: Record<string, { min: number; max: number }>) => Object.entries(tasks).map(([name, { min, max }]) => [name, min, max])
  expect(limits(TASKS)).toEqual(limits(Object.fromEntries(Object.entries(API_TASKS).map(([name, t]) => [name, t.papers]))))
})

test('says why a task cannot start', () => {
  expect(taskProblem('compare', 1)).toBe('Pick at least 2 papers')
  expect(taskProblem('gaps', 0)).toBe('Pick at least 1 paper')
  expect(taskProblem('compare', 6)).toBe('Pick at most 5 papers (6 picked)')
  expect(taskProblem('compare', 5)).toBeNull()
  expect([isTask('gaps'), isTask('agent')]).toEqual([true, false])
})

test('has every mode that Auto can choose, and names the choice', () => {
  expect(MODES.map((m) => m.id).sort()).toEqual([...Object.keys(API_MODES), 'auto'].sort() as never)
  const step = { id: 'route', tool: 'choose_mode', input: 'gaps', found: 1, added: 1 }
  expect(autoChoice([step, { id: 'a', tool: 'read_paper', input: 'A paper' }])).toBe('Gaps')
  expect(autoChoice([{ id: 'a', tool: 'read_paper', input: 'A paper' }])).toBeNull()
})
