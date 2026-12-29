import React, { useState } from 'react'
import { Library, Paper } from '../types.ts'
import {
  FolderOpen,
  Upload,
  CheckCircle2,
  Loader2,
  AlertCircle,
  BookCheck,
  BookOpen,
  Layers,
  Trash2,
  FolderPlus,
  X,
} from 'lucide-react'

interface PaperListProps {
  libraries: Library[]
  activeLibraryUid: string
  onSelectLibrary: (libraryUid: string) => void
  onCreateLibrary: (name: string) => Promise<void>
  onDeleteLibrary: (libraryUid: string) => Promise<void>
  papers: Paper[]
  selectedPaperUid: string | null
  onSelectPaper: (paperUid: string | null) => void
  onUploadSuccess: () => void
  onMarkRead: (paperUid: string, read: boolean) => Promise<void>
  onOpenPaper: (paper: Paper) => void
  onDeletePaper: (paperUid: string) => Promise<void>
}

export const PaperList: React.FC<PaperListProps> = ({
  onOpenPaper,
  libraries,
  activeLibraryUid,
  onSelectLibrary,
  onCreateLibrary,
  onDeleteLibrary,
  papers,
  selectedPaperUid,
  onSelectPaper,
  onUploadSuccess,
  onDeletePaper,
  onMarkRead,
}) => {
  const [isUploading, setIsUploading] = useState(false)
  const [isDraggingOver, setIsDraggingOver] = useState(false)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [uploadCount, setUploadCount] = useState<{ done: number; total: number } | null>(null)
  const [deletingUid, setDeletingUid] = useState<string | null>(null)

  const [showNewLibForm, setShowNewLibForm] = useState(false)
  const [newLibName, setNewLibName] = useState('')
  const [isCreatingLib, setIsCreatingLib] = useState(false)

  const activeLibrary = libraries.find((l) => l.library_uid === activeLibraryUid) || null

  const handleCreateLibSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newLibName.trim() || isCreatingLib) return
    setIsCreatingLib(true)
    try {
      await onCreateLibrary(newLibName.trim())
      setNewLibName('')
      setShowNewLibForm(false)
    } finally {
      setIsCreatingLib(false)
    }
  }

  const uploadFiles = async (files: File[]) => {
    if (files.length === 0) return

    const invalid = files.find((f) => !f.name.toLowerCase().endsWith('.pdf'))
    if (invalid) {
      setUploadError(`Unsupported file "${invalid.name}". Only PDF files are allowed.`)
      return
    }

    setIsUploading(true)
    setUploadError(null)
    setUploadCount({ done: 0, total: files.length })

    try {
      for (let i = 0; i < files.length; i++) {
        const formData = new FormData()
        formData.append('file', files[i])
        formData.append('library_uid', activeLibraryUid)

        const res = await fetch('/api/papers/upload', {
          method: 'POST',
          body: formData,
        })

        if (!res.ok) {
          throw new Error(`Upload failed for ${files[i].name}`)
        }
        setUploadCount({ done: i + 1, total: files.length })
      }
      onUploadSuccess()
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to upload paper'
      setUploadError(msg)
    } finally {
      setIsUploading(false)
      setUploadCount(null)
    }
  }

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || [])
    await uploadFiles(files)
    if (e.target) e.target.value = ''
  }

  const handleDrop = async (e: React.DragEvent<HTMLLabelElement>) => {
    e.preventDefault()
    setIsDraggingOver(false)
    if (isUploading) return
    const files = Array.from(e.dataTransfer.files || [])
    await uploadFiles(files)
  }

  return (
    <div className="panel" style={{ height: '100%' }}>
      <div className="panel-header" style={{ flexDirection: 'column', alignItems: 'stretch', gap: '10px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <FolderOpen style={{ width: 16, height: 16, color: 'var(--accent-primary)' }} />
            <h2 style={{ fontSize: '0.875rem', fontWeight: 700, color: 'var(--text-main)' }}>
              Project
            </h2>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <button
              type="button"
              onClick={() => setShowNewLibForm((v) => !v)}
              className="btn-ghost"
              style={{ padding: '4px 7px', fontSize: '0.72rem' }}
              title="Create new project"
            >
              {showNewLibForm ? <X style={{ width: 13, height: 13 }} /> : <FolderPlus style={{ width: 13, height: 13 }} />}
              <span>{showNewLibForm ? 'Cancel' : 'New'}</span>
            </button>
            {activeLibraryUid !== 'lib_default' && (
              <button
                type="button"
                onClick={() => onDeleteLibrary(activeLibraryUid)}
                className="btn-ghost"
                style={{ padding: '4px 6px', color: 'var(--text-dim)' }}
                title={`Delete "${activeLibrary?.name || 'project'}" with its papers, chats and files`}
              >
                <Trash2 style={{ width: 13, height: 13 }} />
              </button>
            )}
          </div>
        </div>

        <select
          value={activeLibraryUid}
          onChange={(e) => onSelectLibrary(e.target.value)}
          className="input-field"
          style={{ width: '100%', padding: '7px 10px', fontSize: '0.8125rem', background: 'var(--bg-surface)' }}
        >
          {libraries.map((lib) => (
            <option key={lib.library_uid} value={lib.library_uid}>
              {lib.name} ({lib.paper_count})
            </option>
          ))}
        </select>

        {showNewLibForm && (
          <form onSubmit={handleCreateLibSubmit} style={{ display: 'flex', gap: '6px' }}>
            <input
              type="text"
              value={newLibName}
              onChange={(e) => setNewLibName(e.target.value)}
              placeholder="New project name..."
              className="input-field"
              style={{ flex: 1, padding: '6px 10px', fontSize: '0.78rem' }}
            />
            <button
              type="submit"
              disabled={!newLibName.trim() || isCreatingLib}
              className="btn-primary"
              style={{ padding: '6px 10px', fontSize: '0.75rem' }}
            >
              Add
            </button>
          </form>
        )}
      </div>

      <div style={{ padding: '12px', borderBottom: '1px solid var(--border-subtle)' }}>
        <label
          onDragOver={(e) => {
            e.preventDefault()
            setIsDraggingOver(true)
          }}
          onDragLeave={() => setIsDraggingOver(false)}
          onDrop={handleDrop}
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '5px',
            padding: '12px',
            borderRadius: '10px',
            border: `1px dashed ${isDraggingOver ? 'var(--accent-primary)' : 'rgba(70, 52, 34, 0.16)'}`,
            background: isDraggingOver ? 'rgba(47, 107, 79, 0.1)' : 'rgba(70, 52, 34, 0.02)',
            cursor: isUploading ? 'not-allowed' : 'pointer',
            transition: 'all 0.15s ease',
            textAlign: 'center',
          }}
        >
          <div
            style={{
              width: 28,
              height: 28,
              borderRadius: '8px',
              background: 'rgba(47, 107, 79, 0.14)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            {isUploading ? (
              <Loader2 className="spin" style={{ width: 14, height: 14, color: 'var(--accent-primary)' }} />
            ) : (
              <Upload style={{ width: 14, height: 14, color: 'var(--accent-primary)' }} />
            )}
          </div>
          <div style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-main)' }}>
            {isUploading && uploadCount
              ? `Uploading ${uploadCount.done}/${uploadCount.total}...`
              : `Add PDF to ${activeLibrary?.name || 'Project'}`}
          </div>
          <div style={{ fontSize: '0.7rem', color: 'var(--text-dim)' }}>
            Click or drag & drop PDF
          </div>
          <input
            type="file"
            accept=".pdf"
            multiple
            onChange={handleFileUpload}
            disabled={isUploading}
            style={{ display: 'none' }}
          />
        </label>

        {uploadError && (
          <div
            style={{
              marginTop: '8px',
              padding: '8px 10px',
              background: 'rgba(168, 50, 62, 0.1)',
              border: '1px solid rgba(168, 50, 62, 0.28)',
              borderRadius: '8px',
              color: 'var(--accent-rose)',
              fontSize: '0.75rem',
            }}
          >
            {uploadError}
          </div>
        )}
      </div>

      <div style={{ padding: '10px 12px 4px' }}>
        <button
          type="button"
          onClick={() => onSelectPaper(null)}
          style={{
            width: '100%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '8px 10px',
            borderRadius: '8px',
            border: selectedPaperUid === null ? '1px solid var(--border-active)' : '1px solid transparent',
            background: selectedPaperUid === null ? 'rgba(47, 107, 79, 0.12)' : 'transparent',
            color: selectedPaperUid === null ? 'var(--accent-primary)' : 'var(--text-muted)',
            fontSize: '0.8125rem',
            fontWeight: 600,
            cursor: 'pointer',
            transition: 'all 0.15s ease',
          }}
        >
          <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Layers style={{ width: 14, height: 14, color: selectedPaperUid === null ? 'var(--accent-primary)' : 'var(--text-dim)' }} />
            All in this project
          </span>
          <span style={{ fontSize: '0.72rem', color: 'var(--text-dim)' }}>{papers.length}</span>
        </button>
      </div>

      <div style={{ flex: 1, overflowY: 'auto', padding: '6px 12px 12px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
        {papers.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '28px 12px', color: 'var(--text-dim)', fontSize: '0.8125rem' }}>
            <p style={{ color: 'var(--text-muted)', fontWeight: 500 }}>This project has no papers yet</p>
            <p style={{ fontSize: '0.75rem', marginTop: '4px' }}>
              Upload a PDF above to add it to this project.
            </p>
          </div>
        ) : (
          papers.map((p) => {
            const isSelected = selectedPaperUid === p.paper_uid
            const isDeleting = deletingUid === p.paper_uid
            return (
              <div
                key={p.paper_uid}
                style={{
                  display: 'flex',
                  alignItems: 'stretch',
                  gap: '4px',
                  padding: '10px 10px 10px 12px',
                  borderRadius: '10px',
                  background: isSelected ? 'rgba(47, 107, 79, 0.12)' : 'rgba(70, 52, 34, 0.02)',
                  border: isSelected ? '1px solid var(--border-active)' : '1px solid var(--border-subtle)',
                  transition: 'all 0.15s ease',
                }}
              >
                <button
                  type="button"
                  onClick={() => onSelectPaper(isSelected ? null : p.paper_uid)}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '6px',
                    textAlign: 'left',
                    background: 'transparent',
                    border: 'none',
                    cursor: 'pointer',
                    padding: 0,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '8px', width: '100%' }}>
                    <h4
                      className="line-clamp-2"
                      style={{ fontSize: '0.8125rem', fontWeight: 600, color: 'var(--text-main)', lineHeight: 1.4 }}
                    >
                      {p.title}
                    </h4>
                    {p.status === 'indexed' && (
                      <CheckCircle2 style={{ width: 14, height: 14, color: 'var(--accent-emerald)', flexShrink: 0, marginTop: 2 }} />
                    )}
                    {p.status === 'processing' && (
                      <Loader2 className="spin" style={{ width: 14, height: 14, color: 'var(--accent-amber)', flexShrink: 0, marginTop: 2 }} />
                    )}
                    {p.status === 'failed' && (
                      <AlertCircle style={{ width: 14, height: 14, color: 'var(--accent-rose)', flexShrink: 0, marginTop: 2 }} />
                    )}
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.72rem', color: 'var(--text-dim)' }}>
                    {p.status === 'processing' ? (
                      <span style={{ color: 'var(--accent-amber)' }}>Indexing paper...</span>
                    ) : p.status === 'failed' ? (
                      <span
                        className="line-clamp-2"
                        title={p.error_message ?? undefined}
                        style={{ color: 'var(--accent-rose)' }}
                      >
                        Indexing failed{p.error_message ? `: ${p.error_message}` : ''}
                      </span>
                    ) : (
                      <>
                        <span>{p.total_pages}p</span>
                        <span>·</span>
                        <span>{p.total_chunks} chunks</span>
                        {p.total_entities > 0 && <><span>·</span><span>{p.total_entities} entities</span></>}
                      </>
                    )}
                  </div>
                </button>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', flexShrink: 0 }}>
                  {(p.status === 'indexed' || p.status === 'failed') && (
                    <button type="button" onClick={() => onOpenPaper(p)} className="btn-ghost" style={{ padding: '4px 6px' }} aria-label={`Open the PDF of ${p.title}`} title="Open the PDF">
                      <BookOpen style={{ width: 14, height: 14 }} />
                    </button>
                  )}
                  {p.status === 'indexed' && (
                    <button
                      type="button"
                      onClick={() => onMarkRead(p.paper_uid, !p.read_at)}
                      aria-pressed={Boolean(p.read_at)}
                      aria-label={`I have read ${p.title}`}
                      className="btn-ghost"
                      style={{ padding: '4px 6px', alignSelf: 'flex-start', color: p.read_at ? 'var(--accent-amber)' : 'var(--text-dim)', flexShrink: 0 }}
                      title={p.read_at ? 'You marked this as read. Click to undo' : 'Mark as read'}
                    >
                      <BookCheck style={{ width: 14, height: 14 }} />
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={isDeleting}
                    onClick={async (e) => {
                      e.stopPropagation()
                      setDeletingUid(p.paper_uid)
                      try {
                        await onDeletePaper(p.paper_uid)
                      } finally {
                        setDeletingUid(null)
                      }
                    }}
                    className="btn-ghost"
                    style={{
                      padding: '4px 6px',
                      alignSelf: 'flex-start',
                      color: 'var(--text-dim)',
                      flexShrink: 0,
                    }}
                    title="Remove from this project and its knowledge graph"
                  >
                    {isDeleting ? (
                      <Loader2 className="spin" style={{ width: 13, height: 13 }} />
                    ) : (
                      <Trash2 style={{ width: 13, height: 13 }} />
                    )}
                  </button>
                </div>
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}
