import React, { useState } from 'react'
import { BookCheck, Trash2 } from 'lucide-react'
import { Memory, Paper, SubgraphData } from '../types.ts'
import { GraphCanvas } from './GraphCanvas.tsx'
import { NotePage } from './NotePage.tsx'

interface MemoryPanelProps {
  memory: Memory | undefined
  graph: SubgraphData | undefined
  error: string | null
  papers: Paper[]
  onSaveNote: (text: string) => Promise<void>
  onChangeNote: (noteUid: string, text: string) => Promise<void>
  onDeleteNote: (noteUid: string) => Promise<void>
  onMarkRead: (paperUid: string, read: boolean) => Promise<void>
}

export const MemoryPanel: React.FC<MemoryPanelProps> = ({ memory, graph, error, papers, onSaveNote, onChangeNote, onDeleteNote, onMarkRead }) => {
  const [showsMap, setShowsMap] = useState(false)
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
      <div role="group" aria-label="Notes view" className="memory-views">
        <button type="button" aria-pressed={!showsMap} className={`pill ${showsMap ? '' : 'pill-cyan'}`} onClick={() => setShowsMap(false)}>List</button>
        <button type="button" aria-pressed={showsMap} className={`pill ${showsMap ? 'pill-cyan' : ''}`} onClick={() => setShowsMap(true)}>Map</button>
        <span>Your own words, never a source for an answer.</span>
      </div>
      {problem && <p role="alert" className="memory-problem">{problem}</p>}
      {showsMap ? (
        <GraphCanvas data={graph} question={null} showMentions />
      ) : (
        <div className="memory-list">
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
                  new Date(note.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }),
                  note.question && `asked: ${note.question}`,
                  note.paper_uids.length > 0 && `about ${note.paper_uids.map(title).join(', ')}`,
                  note.topics.length > 0 && `names in the graph: ${note.topics.join(', ')}`,
                ].filter(Boolean).join(' · ')}
              </NotePage>
            ))}
          </section>
          {memory.next.length > 0 && (
            <section>
              <h3>Read next</h3>
              <ul>
                {memory.next.map((p) => (
                  <li key={p.paper_uid}>
                    <div>
                      <strong>{p.title}</strong>
                      <p>Connected through {p.via.join(', ')}</p>
                    </div>
                    <button type="button" className="btn-ghost" onClick={() => attempt(onMarkRead(p.paper_uid, true))} aria-label={`Mark as read: ${p.title}`} title="Mark as read">
                      <BookCheck style={{ width: 14, height: 14 }} />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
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
      )}
    </>
  )
}
