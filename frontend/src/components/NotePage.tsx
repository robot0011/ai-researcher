import React, { useState } from 'react'

interface NotePageProps {
  /** The saved note. Without it, this is an empty page for a new one. */
  text?: string
  autoFocus?: boolean
  onSave: (text: string) => Promise<void>
  /** Called when the user leaves a new page, with or without a note on it. */
  onLeave?: (saved: boolean) => void
  children?: React.ReactNode
}

/** A page to write on. It saves by itself when the user leaves it. */
export const NotePage: React.FC<NotePageProps> = ({ text = '', autoFocus, onSave, onLeave, children }) => {
  const [draft, setDraft] = useState(text)
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved'>('idle')
  const [error, setError] = useState<string | null>(null)
  const words = draft.trim()
  const isChanged = words !== text.trim()

  const save = async () => {
    if (status === 'saving') return
    // A note is only removed with its delete button, never by emptying it.
    if (!words || !isChanged) {
      setDraft(text)
      onLeave?.(false)
      return
    }
    setError(null)
    setStatus('saving')
    try {
      await onSave(words)
      setDraft(text ? words : '')
      setStatus('saved')
      onLeave?.(true)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The note could not be saved.')
      setStatus('idle')
    }
  }

  return (
    <div className="note-page">
      <textarea
        autoFocus={autoFocus}
        aria-label={text ? 'Edit your note' : 'New note'}
        placeholder="Write a note..."
        rows={text ? 1 : 3}
        maxLength={2000}
        readOnly={status === 'saving'}
        value={draft}
        onChange={(e) => { setDraft(e.target.value); setStatus('idle') }}
        onBlur={() => void save()}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) e.currentTarget.blur() }}
      />
      {error && <p role="alert" className="note-error">Not saved: {error} <button type="button" className="link-button" onClick={() => void save()}>Try again</button></p>}
      <div className="note-foot">
        <div>{children}</div>
        <span role="status">{status === 'saving' ? 'Saving...' : status === 'saved' ? 'Saved' : words && isChanged && !error ? 'Saves when you click elsewhere' : ''}</span>
      </div>
    </div>
  )
}
