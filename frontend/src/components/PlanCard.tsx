import React, { useState } from 'react'
import { BookOpen, FileSearch, Globe, ListChecks, X } from 'lucide-react'
import { planCost, planProblem, stepLabel, withoutStep } from '../plan.ts'
import { Plan, PlanStep } from '../types.ts'

const ICONS: Record<PlanStep['do'], typeof Globe> = { search: BookOpen, check_all: ListChecks, search_each: FileSearch, web: Globe }

interface PlanCardProps {
  plan: Plan
  paperName: (uid: string) => string
  /** Another question or this plan is running. */
  disabled: boolean
  onRun: (steps: PlanStep[]) => void
  onCancel: () => void
}

export const PlanCard: React.FC<PlanCardProps> = ({ plan, paperName, disabled, onRun, onCancel }) => {
  const [steps, setSteps] = useState(plan.steps)
  if (plan.status === 'cancelled') return <p className="plan-note">This plan was cancelled. Nothing was searched.</p>

  const problem = planProblem(steps)
  const usesWeb = steps.some((s) => s.do === 'web')

  return (
    <form
      aria-label="Plan"
      className="plan"
      onSubmit={(e) => {
        e.preventDefault()
        if (!problem && !disabled) onRun(steps)
      }}
    >
      <p className="plan-title">Here is my plan. Change it if you like, then run it.</p>
      <ol>
        {steps.map((step) => {
          const Icon = ICONS[step.do]
          return (
            <li key={step.id}>
              <Icon aria-hidden style={{ width: 15, height: 15 }} />
              <div>
                <label htmlFor={`${plan.uid}-${step.id}`}>
                  {stepLabel(step)}
                  {step.paper_uid && <span className="plan-paper"> in {paperName(step.paper_uid)}</span>}
                </label>
                <input
                  id={`${plan.uid}-${step.id}`}
                  className="input-field"
                  value={step.query}
                  maxLength={300}
                  disabled={disabled}
                  onChange={(e) => setSteps((all) => all.map((s) => (s.id === step.id ? { ...s, query: e.target.value } : s)))}
                />
              </div>
              <button type="button" className="btn-ghost" disabled={disabled} onClick={() => setSteps((all) => withoutStep(all, step.id))} aria-label={`Remove step: ${stepLabel(step)} ${step.query}`} title="Remove this step">
                <X style={{ width: 14, height: 14 }} />
              </button>
            </li>
          )
        })}
      </ol>
      {usesWeb && <p className="plan-note">The words of the web step are sent to a search company. Nothing from inside your papers is.</p>}
      {problem && <p role="alert" className="plan-note">{problem}</p>}
      <div className="plan-actions">
        <button type="submit" className="btn-primary" disabled={disabled || problem !== null}>Run plan</button>
        <button type="button" className="btn-secondary" disabled={disabled} onClick={onCancel}>Cancel</button>
        <span className="plan-note">About ${planCost(plan, steps).toFixed(3)}</span>
      </div>
    </form>
  )
}
