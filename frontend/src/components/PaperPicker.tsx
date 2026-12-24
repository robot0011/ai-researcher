import React from 'react'
import { PaperTask, Paper } from '../types.ts'
import { TASKS, taskProblem } from '../tasks.ts'

interface PaperPickerProps {
  task: PaperTask
  papers: Paper[]
  picked: string[]
  onChange: (uids: string[]) => void
  disabled: boolean
}

/** Chooses the papers that a task reads. */
export const PaperPicker: React.FC<PaperPickerProps> = ({ task, papers, picked, onChange, disabled }) => {
  const problem = taskProblem(task, picked.length)
  const toggle = (uid: string) => onChange(picked.includes(uid) ? picked.filter((p) => p !== uid) : [...picked, uid])
  const canPickAll = picked.length === 0 && papers.length <= TASKS[task].max

  return (
    <div className="picker">
      <div className="picker-head">
        <span>{problem ?? `${picked.length} paper${picked.length === 1 ? '' : 's'} picked`}</span>
        {(canPickAll || picked.length > 0) && (
          <button type="button" className="link-button" disabled={disabled} onClick={() => onChange(canPickAll ? papers.map((p) => p.paper_uid) : [])}>
            {canPickAll ? 'Pick all' : 'Clear'}
          </button>
        )}
      </div>
      <div className="picker-list" role="group" aria-label="Papers to read">
        {papers.map((paper) => {
          const isPicked = picked.includes(paper.paper_uid)
          return (
            <button
              type="button"
              key={paper.paper_uid}
              onClick={() => toggle(paper.paper_uid)}
              aria-pressed={isPicked}
              disabled={disabled}
              title={paper.title}
              className={`pill picker-paper ${isPicked ? 'pill-emerald' : ''}`}
            >
              <span>{paper.title}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
