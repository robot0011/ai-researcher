import React, { useState } from 'react'
import { Check, ExternalLink, Loader2, Plus, RotateCcw } from 'lucide-react'
import { findInLibrary } from '../literature.ts'
import { Citation, Paper } from '../types.ts'

interface PaperSuggestionsProps {
  suggestions: Citation[]
  papers: Paper[]
  added: Record<string, string>
  libraryName: string
  /** Downloads the paper into the open library. */
  onAdd: (suggestion: Citation) => Promise<void>
  /** Missing when there is no question to ask again. */
  onAskAgain?: () => void
  disabled: boolean
}

export const PaperSuggestions: React.FC<PaperSuggestionsProps> = ({ suggestions, papers, added, libraryName, onAdd, onAskAgain, disabled }) => {
  const [downloading, setDownloading] = useState<string[]>([])
  const [errors, setErrors] = useState<Record<string, string>>({})

  const add = async (suggestion: Citation) => {
    const uid = suggestion.chunk_uid
    setDownloading((all) => [...all, uid])
    setErrors(({ [uid]: _, ...others }) => others)
    try {
      await onAdd(suggestion)
    } catch (error) {
      setErrors((all) => ({ ...all, [uid]: error instanceof Error ? error.message : 'The paper could not be added.' }))
    } finally {
      setDownloading((all) => all.filter((other) => other !== uid))
    }
  }

  const copies = suggestions.map((s) => findInLibrary(s, papers, added))

  return (
    <>
      <ul className="suggestions">
        {suggestions.map((s, i) => {
          const copy = copies[i]
          const busy = downloading.includes(s.chunk_uid) || copy?.status === 'processing' || copy?.status === 'pending'
          const error = errors[s.chunk_uid] ?? (copy?.status === 'failed' ? `Reading failed: ${copy.error_message ?? 'unknown reason'}` : null)
          return (
            <li key={s.chunk_uid}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <a href={s.url} target="_blank" rel="noreferrer">
                  {s.title} <ExternalLink style={{ width: 12, height: 12, verticalAlign: '-1px' }} />
                </a>
                <p>{s.reason}</p>
                {error && <p role="alert" style={{ color: 'var(--accent-rose)' }}>{error}</p>}
              </div>
              {copy?.status === 'indexed' ? (
                <span className="pill pill-emerald"><Check style={{ width: 11, height: 11 }} /> In project</span>
              ) : (
                <button type="button" className="btn-secondary" disabled={busy} onClick={() => add(s)} title={`Download from arXiv into ${libraryName}`}>
                  {busy ? <Loader2 className="spin" style={{ width: 13, height: 13 }} /> : <Plus style={{ width: 13, height: 13 }} />}
                  {downloading.includes(s.chunk_uid) ? 'Downloading' : busy ? 'Reading' : error ? 'Try again' : 'Add to project'}
                </button>
              )}
            </li>
          )
        })}
      </ul>
      {onAskAgain && copies.some((copy) => copy?.status === 'indexed') && (
        <button type="button" className="btn-primary" style={{ marginTop: '12px' }} disabled={disabled} onClick={onAskAgain}>
          <RotateCcw style={{ width: 13, height: 13 }} /> Ask the question again
        </button>
      )}
    </>
  )
}
