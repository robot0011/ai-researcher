import type { Plan, PlanStep } from './types.ts'

const LABELS: Record<PlanStep['do'], string> = {
  search: 'Search for',
  check_all: 'Check every paper for',
  search_each: 'In each paper found, look for',
  web: 'Search the web for',
}

export const stepLabel = (step: PlanStep) => LABELS[step.do]

/** Removes a step together with the steps that open the papers it finds. */
export const withoutStep = (steps: PlanStep[], id: string) => steps.filter((s) => s.id !== id && s.from !== id)

export const planCost = (plan: Plan, steps: PlanStep[]) => plan.base_cost + steps.reduce((sum, s) => sum + (s.cost ?? 0), 0)

/** What keeps the plan from running, or null. The API checks everything again. */
export function planProblem(steps: PlanStep[]): string | null {
  if (steps.length === 0) return 'Every step was removed. Cancel the plan, or ask again.'
  if (steps.some((s) => s.query.trim().length < 2)) return 'Every step needs some text.'
  return null
}
