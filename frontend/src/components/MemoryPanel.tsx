import React, { useState } from 'react'
import { Trash2 } from 'lucide-react'
import { Memory, MemoryFact, Paper } from '../types.ts'
import { NotePage } from './NotePage.tsx'

interface MemoryPanelProps {
  memory: Memory | undefined
  error: string | null
  papers: Paper[]
  onSaveNote: (text: string) => Promise<void>
  onChangeNote: (noteUid: string, text: string) => Promise<void>
  onDeleteNote: (noteUid: string) => Promise<void>
  onDeleteFact: (factUid: string) => Promise<void>
  onMarkRead: (paperUid: string, read: boolean) => Promise<void>
}

const showDate = (date: string) => new Date(date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })

const describeTime = ({ valid_at, invalid_at }: MemoryFact) => (invalid_at ? `${showDate(valid_at)} to ${showDate(invalid_at)}, replaced` : `since ${showDate(valid_at)}`)

export const MemoryPanel: React.FC<MemoryPanelProps> = ({ memory, error, papers, onSaveNote, onChangeNote, onDeleteNote, onDeleteFact, onMarkRead }) => {
  const [failure, setFailure] = useState<string | null>(null)
  const attempt = async (action: Promise<void>) => {
    setFailure(null)
    await action.catch((reason: unknown) => setFailure(reason instanceof Error ? reason.message : String(reason)))
  }
  const title = (uid: string) => papers.find((p) => p.paper_uid === uid)?.title ?? 'Removed paper'
  const problem = failure ?? error

  if (problem && !memory) return <div className="panel-empty" role="alert">{problem}</div>
  if (!memory) return <div className="panel-empty">Loading your notes...</div>

  return (
    <>
      <p className="memory-views">Your own words, never a source for an answer.</p>
      {problem && <p role="alert" className="memory-problem">{problem}</p>}
      <div className="memory-list">
        {memory.problem && <p role="alert" className="memory-problem">The last message could not be read: {memory.problem}</p>}
        <details className="memory-facts">
          <summary>Remembered about you ({memory.facts.length})</summary>
          <p>The app reads these facts out of your messages and notes, and uses them in every chat of this project.</p>
          <ul>
            {memory.facts.map((fact) => (
              <li key={fact.fact_uid} className={fact.invalid_at ? 'fact-ended' : undefined}>
                <div>
                  <div>{fact.text}</div>
                  <p>{describeTime(fact)} · {fact.from_note ? 'from a note' : 'from a chat'}</p>
                </div>
                <button
                  type="button"
                  className="btn-ghost"
                  aria-label={`Forget: ${fact.text}`}
                  title="Forget this"
                  onClick={() => {
                    if (window.confirm('Forget this? This cannot be undone.')) void attempt(onDeleteFact(fact.fact_uid))
                  }}
                >
                  <Trash2 style={{ width: 13, height: 13 }} />
                </button>
              </li>
            ))}
          </ul>
        </details>
        <section className="note-pages">
          <NotePage onSave={onSaveNote} />
          {memory.notes.map((note) => (
            <NotePage key={note.note_uid} text={note.text} onSave={(words) => onChangeNote(note.note_uid, words)}>
              <button
                type="button"
                className="btn-ghost"
                aria-label={`Delete note: ${note.text.slice(0, 60)}`}
                title="Delete note"
                onClick={() => {
                  if (window.confirm('Delete this note? This cannot be undone.')) void attempt(onDeleteNote(note.note_uid))
                }}
              >
                <Trash2 style={{ width: 13, height: 13 }} />
              </button>
              {[
                showDate(note.created_at),
                note.question && `asked: ${note.question}`,
                note.paper_uids.length > 0 && `about ${note.paper_uids.map(title).join(', ')}`,
              ].filter(Boolean).join(' · ')}
            </NotePage>
          ))}
        </section>
        {memory.read.length > 0 && <section>
          <h3>Read ({memory.read.length})</h3>
          <ul>
            {memory.read.map((uid) => (
              <li key={uid}>
                <div>{title(uid)}</div>
                <button type="button" className="btn-ghost" onClick={() => attempt(onMarkRead(uid, false))}>Undo</button>
              </li>
            ))}
          </ul>
        </section>}
      </div>
    </>
  )
}
