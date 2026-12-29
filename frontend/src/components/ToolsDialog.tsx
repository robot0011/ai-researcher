import React, { useEffect, useRef } from 'react'
import { useQueries, useQuery } from '@tanstack/react-query'
import { BookText, ClipboardList, Table2, Telescope, X } from 'lucide-react'
import { listFiles, readFile } from '../api.ts'
import { FILE_KINDS, TASKS, defaultRequest, openGaps, plainGap, taskProblem } from '../tasks.ts'
import type { Paper, Tool, ToolForm } from '../types.ts'

export const TOOLS = [
  { id: 'compare', icon: Table2, does: 'Pick papers, get one table with sources.' },
  { id: 'gaps', icon: Telescope, does: 'Pick papers, see what nobody has done yet.' },
  { id: 'review', icon: BookText, does: 'Name a topic, get a draft to edit.' },
  { id: 'proposal', icon: ClipboardList, does: 'Answer five questions, get a research plan.' },
] as const

interface ToolsDialogProps {
  form: ToolForm
  onChange: (form: ToolForm) => void
  onPickTool: (tool: Tool) => void
  papers: Paper[]
  libraryUid: string
  /** Auto opened the form for a request in the chat. */
  fromChat: boolean
  /** Another answer is being written. */
  busy: boolean
  onRun: (form: ToolForm) => void
  onClose: () => void
}

const toggled = (uids: string[], uid: string) => (uids.includes(uid) ? uids.filter((u) => u !== uid) : [...uids, uid])

/** The form of the tools that read chosen papers. The work itself is shown in the chat. */
export const ToolsDialog: React.FC<ToolsDialogProps> = ({ form, onChange, onPickTool, papers, libraryUid, fromChat, busy, onRun, onClose }) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null)
  const textRef = useRef<HTMLInputElement | null>(null)
  useEffect(() => {
    dialogRef.current?.showModal()
    textRef.current?.focus()
  }, [])
  const { data: files = [] } = useQuery({ queryKey: ['files', libraryUid], queryFn: () => listFiles(libraryUid) })
  const usable = files.filter((f) => f.kind === 'compare' || f.kind === 'gaps')

  const { tool, text, paper_uids: picked, file_uids: included } = form
  const task = TASKS[tool]
  const isProposal = tool === 'proposal'
  const gaps = useQueries({
    queries: files.filter((f) => isProposal && f.kind === 'gaps').map((f) => ({ queryKey: ['file', f.file_uid], queryFn: () => readFile(f.file_uid) })),
    combine: (results) => results.flatMap(({ data }) => (data ? openGaps(data).map((gap) => ({ gap, file_uid: data.file_uid })) : [])),
  })
  const hasGap = isProposal && included.length > 0
  const canPickAll = picked.length === 0 && papers.length <= task.max
  const problem = busy ? 'Wait until the current answer is finished' : papers.length === 0 ? 'Add a paper to this project first' : taskProblem(tool, picked.length, text)

  const run = (e: React.FormEvent) => {
    e.preventDefault()
    if (!problem) onRun({ ...form, text: text.trim() || defaultRequest(tool, papers.filter((p) => picked.includes(p.paper_uid)).map((p) => p.title)), file_uids: tool === 'review' || isProposal ? included : [] })
  }

  return (
    <dialog ref={dialogRef} className="settings" aria-labelledby="tools-title" onClose={onClose}>
      <div className="panel-header">
        <h2 id="tools-title">Tools</h2>
        <button type="button" className="btn-ghost" aria-label="Close tools" onClick={() => dialogRef.current?.close()}><X style={{ width: 16, height: 16 }} /></button>
      </div>
      <form className="settings-body" onSubmit={run}>
        <div className="plan-actions" role="group" aria-label="Tool">
          {TOOLS.map(({ id, icon: Icon }) => (
            <button key={id} type="button" className={`btn-secondary ${tool === id ? 'is-chosen' : ''}`} aria-pressed={tool === id} onClick={() => onPickTool(id)}>
              <Icon style={{ width: 14, height: 14 }} /> {TASKS[id].label}
            </button>
          ))}
        </div>
        <div className="settings-form">
          <h3>{task.title}</h3>
          <p className="review-quiet">{fromChat ? 'Filled in from your message. Check it, then run it.' : task.intro}</p>
          <label htmlFor="tool-text">{task.field}</label>
          <input ref={textRef} id="tool-text" className="input-field" autoComplete="off" maxLength={300} placeholder={task.placeholder} value={hasGap ? '' : text} onChange={(e) => onChange({ ...form, text: e.target.value, ...(isProposal && { file_uids: [] }) })} />
        </div>
        {isProposal && gaps.length > 0 && (
          <fieldset className="file-choice tool-papers">
            <legend>Or start from a gap that is still open</legend>
            {gaps.map(({ gap, file_uid }) => (
              <label key={`${file_uid} ${gap}`}>
                <input type="radio" name="gap" checked={hasGap && included[0] === file_uid && text === gap} onChange={() => onChange({ ...form, text: gap, file_uids: [file_uid] })} />
                <span>{plainGap(gap)}</span>
              </label>
            ))}
          </fieldset>
        )}
        {!isProposal && <fieldset className="file-choice tool-papers">
          <legend>
            Papers ({picked.length} of {papers.length} picked){' '}
            {(canPickAll || picked.length > 0) && (
              <button type="button" className="link-button" onClick={() => onChange({ ...form, paper_uids: canPickAll ? papers.map((p) => p.paper_uid) : [] })}>
                {canPickAll ? 'Pick all' : 'Clear'}
              </button>
            )}
          </legend>
          {papers.map((p) => (
            <label key={p.paper_uid}>
              <input type="checkbox" checked={picked.includes(p.paper_uid)} onChange={() => onChange({ ...form, paper_uids: toggled(picked, p.paper_uid) })} />
              <span>{p.title}</span>
            </label>
          ))}
        </fieldset>}
        {tool === 'review' && usable.length > 0 && (
          <fieldset className="file-choice tool-papers">
            <legend>Add saved comparisons and gaps, as they are (optional)</legend>
            {usable.map((f) => (
              <label key={f.file_uid}>
                <input type="checkbox" checked={included.includes(f.file_uid)} disabled={!included.includes(f.file_uid) && included.length >= 10} onChange={() => onChange({ ...form, file_uids: toggled(included, f.file_uid) })} />
                <span>{f.title}</span> <span className="chat-time">{FILE_KINDS[f.kind]}</span>
              </label>
            ))}
          </fieldset>
        )}
        <div className="plan-actions">
          <button type="submit" className="btn-primary" disabled={problem !== null}>{isProposal ? 'Start' : 'Run'}</button>
          <span role="status" className="review-quiet">{problem ?? 'The result is kept in Files.'}</span>
        </div>
      </form>
    </dialog>
  )
}
