import { expect, test } from 'bun:test'
import { planCost, planProblem, withoutStep } from '../src/plan.ts'
import type { PlanStep } from '../src/types.ts'

const step = (id: string, more: Partial<PlanStep> = {}): PlanStep => ({ id, do: 'search', query: 'size', paper_uid: null, from: null, cost: 0.01, ...more })
const steps = [step('s1', { do: 'check_all' }), step('s2', { do: 'search_each', from: 's1' }), step('s3')]

test('removing a step removes the steps that need it', () => {
  expect(withoutStep(steps, 's1').map((s) => s.id)).toEqual(['s3'])
  expect(withoutStep(steps, 's2').map((s) => s.id)).toEqual(['s1', 's3'])
})

test('the price follows the steps that are left', () => {
  const plan = { uid: 'p', status: 'waiting' as const, steps, base_cost: 0.002 }
  expect(planCost(plan, steps)).toBeCloseTo(0.032)
  expect(planCost(plan, [])).toBeCloseTo(0.002)
})

test('an empty plan or step cannot run', () => {
  expect(planProblem(steps)).toBeNull()
  expect(planProblem([])).toContain('removed')
  expect(planProblem([step('s1', { query: ' ' })])).toContain('text')
})
