import { expect, test } from 'bun:test'
import { TASKS as API_TASKS } from '../../api/src/paper-tasks'
import { TASKS, isTask, taskProblem } from '../src/tasks'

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
