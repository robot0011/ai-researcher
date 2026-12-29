import React, { useState } from 'react'
import { NotebookPen } from 'lucide-react'
import { Paper } from '../types.ts'
import { NotePage } from './NotePage.tsx'

interface NoteFormProps {
  /** The papers that the answer above the form cites. The note is linked to them. */
  papers: Paper[]
  onSave: (text: string) => Promise<void>
}

export const NoteForm: React.FC<NoteFormProps> = ({ papers, onSave }) => {
  const [isOpen, setIsOpen] = useState(false)
  const [isSaved, setIsSaved] = useState(false)

  if (isOpen) {
    return (
      <NotePage autoFocus onSave={onSave} onLeave={(saved) => { setIsOpen(false); setIsSaved(saved) }}>
        {papers.length > 0 && `About ${papers.map((p) => p.title).join(' · ')}`}
      </NotePage>
    )
  }
  return (
    <div className="note-offer">
      <button type="button" className="btn-ghost" onClick={() => setIsOpen(true)}>
        <NotebookPen style={{ width: 13, height: 13 }} /> {isSaved ? 'Write another note' : 'Write a note'}
      </button>
      {isSaved && <span role="status">Saved to Notes</span>}
    </div>
  )
}
