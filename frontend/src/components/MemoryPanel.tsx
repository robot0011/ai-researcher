import React, { useState } from 'react'
import { BookCheck, NotebookPen, Trash2 } from 'lucide-react'
import { Memory, Paper, SubgraphData } from '../types.ts'
import { GraphCanvas } from './GraphCanvas.tsx'
import { NoteForm } from './NoteForm.tsx'

interface MemoryPanelProps {
  memory: Memory | undefined
  graph: SubgraphData | undefined
  error: string | null
  papers: Paper[]
  onSaveNote: (text: string) => Promise<void>
  onDeleteNote: (noteUid: string) => Promise<void>
  onMarkRead: (paperUid: string, read: boolean) => Promise<void>
}

export const MemoryPanel: React.FC<MemoryPanelProps> = ({ memory, graph, error, papers, onSaveNote, onDeleteNote, onMarkRead }) => {
  const [showsMap, setShowsMap] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const attempt = async (action: Promise<void>) => {
    setFailure(null)
    await action.catch((reason: unknown) => setFailure(reason instanceof Error ? reason.message : String(reason)))
  }
  const title = (uid: string) => papers.find((p) => p.paper_uid === uid)?.title ?? 'Removed paper'
  const problem = failure ?? error
  const isEmpty = memory?.notes.length === 0 && memory.read.length === 0

  if (problem && !memory) return <div className="panel-empty" role="alert">{problem}</div>
  if (!memory) return <div className="panel-empty">Loading your notes...</div>
  if (isEmpty) {
    return (
      <div className="panel-empty">
        <NotebookPen style={{ width: 28, height: 28, opacity: 0.4 }} />
        <p>Nothing saved in this project yet. Write a note here or under an answer, or mark a paper as read in the list on the left. New chats can use both.</p>
        <NoteForm papers={[]} onSave={onSaveNote} />
      </div>
    )
  }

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
          <NoteForm papers={[]} onSave={onSaveNote} />
          <section>
            <h3>Read next</h3>
            {memory.next.length === 0 && <p>No unread paper shares a name with your notes or the papers you read.</p>}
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
          <section>
            <h3>Notes ({memory.notes.length})</h3>
            <ul>
              {memory.notes.map((note) => (
                <li key={note.note_uid}>
                  <div>
                    <strong style={{ whiteSpace: 'pre-wrap' }}>{note.text}</strong>
                    {note.question && <p>Written when you asked: {note.question}</p>}
                    {note.paper_uids.length > 0 && <p>About {note.paper_uids.map(title).join(' · ')}</p>}
                    {note.topics.length > 0 && <p>Names in the graph: {note.topics.join(', ')}</p>}
                  </div>
                  <button
                    type="button"
                    className="btn-ghost"
                    aria-label={`Delete note: ${note.text.slice(0, 60)}`}
                    onClick={() => {
                      if (window.confirm('Delete this note? This cannot be undone.')) void attempt(onDeleteNote(note.note_uid))
                    }}
                  >
                    <Trash2 style={{ width: 13, height: 13 }} />
                  </button>
                </li>
              ))}
            </ul>
          </section>
          <section>
            <h3>Read ({memory.read.length})</h3>
            <ul>
              {memory.read.map((uid) => (
                <li key={uid}>
                  <div>{title(uid)}</div>
                  <button type="button" className="btn-ghost" onClick={() => attempt(onMarkRead(uid, false))}>Undo</button>
                </li>
              ))}
            </ul>
          </section>
        </div>
      )}
    </>
  )
}
