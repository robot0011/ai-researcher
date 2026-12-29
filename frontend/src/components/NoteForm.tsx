import React, { useState } from 'react'
import { NotebookPen } from 'lucide-react'
import { Paper } from '../types.ts'

interface NoteFormProps {
  /** The papers that the answer above the form cites. The note is linked to them. */
  papers: Paper[]
  onSave: (text: string) => Promise<void>
}

export const NoteForm: React.FC<NoteFormProps> = ({ papers, onSave }) => {
  const [text, setText] = useState<string | null>(null)
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved'>('idle')
  const [error, setError] = useState<string | null>(null)

  if (text === null) {
    return (
      <div className="note-offer">
        <button type="button" className="btn-ghost" onClick={() => { setText(''); setStatus('idle') }}>
          <NotebookPen style={{ width: 13, height: 13 }} /> {status === 'saved' ? 'Write another note' : 'Write a note'}
        </button>
        {status === 'saved' && <span role="status">Saved to Notes</span>}
      </div>
    )
  }

  const save = async () => {
    setError(null)
    setStatus('saving')
    try {
      await onSave(text.trim())
      setText(null)
      setStatus('saved')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The note could not be saved.')
      setStatus('idle')
    }
  }

  return (
    <form className="note-form" onSubmit={(e) => { e.preventDefault(); void save() }}>
      <textarea
        autoFocus
        className="input-field"
        aria-label="Your note"
        placeholder="What do you want to remember, in your own words?"
        rows={3}
        maxLength={2000}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      {papers.length > 0 && <p>Linked to {papers.map((p) => p.title).join(' · ')}</p>}
      {error && <p role="alert" style={{ color: 'var(--accent-rose)' }}>{error}</p>}
      <div className="plan-actions">
        <button type="submit" className="btn-primary" disabled={!text.trim() || status === 'saving'}>Save note</button>
        <button type="button" className="btn-ghost" onClick={() => { setText(null); setError(null) }}>Cancel</button>
      </div>
    </form>
  )
}
