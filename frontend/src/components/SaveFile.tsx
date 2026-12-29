import React, { useState } from 'react'
import { FilePlus2 } from 'lucide-react'

interface SaveFileProps {
  /** Returns the id of the new file. */
  onSave: () => Promise<string>
  onOpen: (fileUid: string) => void
}

export const SaveFile: React.FC<SaveFileProps> = ({ onSave, onOpen }) => {
  const [saved, setSaved] = useState<string | null>(null)
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = async () => {
    setError(null)
    setIsSaving(true)
    try {
      setSaved(await onSave())
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The file could not be saved.')
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <div className="note-offer">
      {saved ? (
        <>
          <span role="status">Saved to Files</span>
          <button type="button" className="btn-ghost" onClick={() => onOpen(saved)}>Open it</button>
        </>
      ) : (
        <button type="button" className="btn-ghost" onClick={save} disabled={isSaving}>
          <FilePlus2 style={{ width: 13, height: 13 }} /> Save to Files
        </button>
      )}
      {error && <span role="alert" style={{ color: 'var(--accent-rose)' }}>{error}</span>}
    </div>
  )
}
