import React, { useEffect, useRef, useState } from 'react'
import { Square } from 'lucide-react'
import { acceptSuggestion, refuseSuggestion, suggestChange } from '../api.ts'
import { AgentStep, Citation, ProjectFile } from '../types.ts'
import { AgentSteps } from './AgentSteps.tsx'
import { CitationContext } from './CitationMark.tsx'
import { MarkdownText } from './MarkdownText.tsx'

interface AiEditProps {
  file: ProjectFile
  from: number
  to: number
  onChanged: (file: ProjectFile) => void
  onClose: () => void
  onAsking: (isAsking: boolean) => void
  paperTitle: (source: Citation) => string
  onOpenSource: (source: Citation) => void
}

/** Asks what the AI should change, and then shows the old and the new text. Only the user puts the new one in the file. */
export const AiEdit: React.FC<AiEditProps> = ({ file, from, to, onChanged, onClose, onAsking, paperTitle, onOpenSource }) => {
  const [instruction, setInstruction] = useState('')
  const [steps, setSteps] = useState<AgentStep[]>([])
  const [isBusy, setIsBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const running = useRef<AbortController | null>(null)
  const { suggestion } = file

  useEffect(() => () => {
    running.current?.abort()
    onAsking(false)
  }, [])

  const run = async (work: (signal: AbortSignal) => Promise<ProjectFile>) => {
    const stop = new AbortController()
    running.current = stop
    setProblem(null)
    setSteps([])
    setIsBusy(true)
    onAsking(true)
    try {
      const changed = await work(stop.signal)
      if (!stop.signal.aborted) onChanged(changed)
    } catch (error) {
      if (!stop.signal.aborted) setProblem(error instanceof Error ? error.message : String(error))
    } finally {
      if (running.current === stop) {
        setIsBusy(false)
        onAsking(false)
      }
    }
  }

  const alert = problem && <p role="alert" className="review-problem" style={{ margin: 0 }}>{problem}</p>

  if (suggestion) {
    return (
      <section className="ai-edit" aria-label="Suggested change">
        <p className="review-quiet">You asked: {suggestion.instruction}</p>
        <CitationContext.Provider value={{ citations: suggestion.citations, paperTitle, onOpenSource }}>
          <div className="ai-versions">
            <section className="is-before"><h3>Before</h3><MarkdownText content={suggestion.before} /></section>
            <section><h3>After</h3><MarkdownText content={suggestion.after} /></section>
          </div>
        </CitationContext.Provider>
        <p className="review-quiet">Every new sentence names a source, and its numbers are in that source. Whether the source says the same is for you to check.</p>
        {alert}
        <div className="plan-actions">
          <button type="button" className="btn-primary" disabled={isBusy} onClick={() => run(() => acceptSuggestion(file, suggestion.uid))}>Use the new text</button>
          <button type="button" className="btn-secondary" disabled={isBusy} onClick={() => run(() => refuseSuggestion(file, suggestion.uid))}>Keep the old text</button>
        </div>
      </section>
    )
  }

  const ask = (event: React.FormEvent) => {
    event.preventDefault()
    if (instruction.trim() && !isBusy) void run((signal) => suggestChange(file, { from, to, instruction: instruction.trim() }, signal, setSteps))
  }

  return (
    <form className="ai-edit" onSubmit={ask}>
      <label htmlFor="ai-instruction">What should the AI change in the marked part?</label>
      <textarea
        id="ai-instruction"
        autoFocus
        className="input-field"
        rows={2}
        maxLength={1000}
        value={instruction}
        onChange={(e) => setInstruction(e.target.value)}
        placeholder="Make this shorter, or add what the papers say about cost"
        disabled={isBusy}
      />
      {isBusy && (steps.length > 0 ? <AgentSteps steps={steps} /> : <p className="review-quiet">Starting...</p>)}
      {alert}
      <div className="plan-actions">
        {isBusy ? (
          <button type="button" className="btn-secondary" onClick={() => { running.current?.abort(); setIsBusy(false); onAsking(false) }}><Square style={{ width: 13, height: 13 }} /> Stop</button>
        ) : (
          <>
            <button type="submit" className="btn-primary" disabled={!instruction.trim()}>Suggest a change</button>
            <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
          </>
        )}
      </div>
    </form>
  )
}
