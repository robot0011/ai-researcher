import React, { useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Trash2 } from 'lucide-react'
import { deleteFile, listFiles, readFile } from '../api.ts'
import { FILE_KINDS } from '../tasks.ts'
import { Citation, FileSummary, ProjectFile } from '../types.ts'
import { FileView } from './FileView.tsx'

interface FilesPageProps {
  libraryUid: string
  openUid: string | null
  onOpen: (uid: string | null) => void
  onUnsaved: (has: boolean) => void
  paperTitle: (source: Citation) => string
  onOpenSource: (source: Citation) => void
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Lists and shows the files of one project. */
export const FilesPage: React.FC<FilesPageProps> = ({ libraryUid, openUid, onOpen, onUnsaved, paperTitle, onOpenSource }) => {
  const [failure, setFailure] = useState<string | null>(null)
  const queries = useQueryClient()

  const { data: files = [], error: listError } = useQuery({ queryKey: ['files', libraryUid], queryFn: () => listFiles(libraryUid) })
  const { data: file, error: readError } = useQuery({
    queryKey: ['file', openUid],
    queryFn: () => readFile(openUid as string),
    enabled: openUid !== null,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  })

  const remove = async ({ file_uid: uid, title: name }: FileSummary) => {
    if (!window.confirm(`Delete the file "${name}"? This cannot be undone.`)) return
    setFailure(null)
    try {
      await deleteFile(uid)
      if (openUid === uid) onOpen(null)
    } catch (error) {
      setFailure(messageOf(error))
    }
    await queries.invalidateQueries({ queryKey: ['files', libraryUid] })
  }

  const show = (changed: ProjectFile) => {
    queries.setQueryData(['file', changed.file_uid], changed)
    void queries.invalidateQueries({ queryKey: ['files', libraryUid] })
  }

  const unsaved = useRef(false)
  const trackUnsaved = (has: boolean) => {
    unsaved.current = has
    onUnsaved(has)
  }
  const close = () => {
    if (!unsaved.current || window.confirm('Your changes are not saved. Leave without saving them?')) onOpen(null)
  }

  /** Reads the file again, because another tab may have changed it. */
  const open = (uid: string) => {
    queries.removeQueries({ queryKey: ['file', uid] })
    onOpen(uid)
  }

  const problem = failure ?? (openUid ? readError?.message : listError?.message)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {openUid && (
        <div className="panel-header" style={{ padding: '10px 16px' }}>
          <button type="button" className="btn-secondary" onClick={close}>
            <ArrowLeft style={{ width: 13, height: 13 }} /> All files
          </button>
          {file && (
            <button type="button" className="btn-ghost" onClick={() => remove(file)} aria-label="Delete this file" title="Delete this file">
              <Trash2 style={{ width: 14, height: 14 }} />
            </button>
          )}
        </div>
      )}

      <div className="review-scroll">
        {problem && <p role="alert" className="review-problem">{problem}</p>}

        {openUid ? (
          file ? <FileView key={file.file_uid} file={file} onChanged={show} onUnsaved={trackUnsaved} paperTitle={paperTitle} onOpenSource={onOpenSource} /> : !readError && <p className="review-quiet">Loading the file...</p>
        ) : (
          <div className="review-column">
            <section className="file-list" aria-label="Saved files">
              {files.length === 0 && <p className="review-quiet">Nothing is saved in this project yet. Comparisons, research gaps, literature reviews and research plans that you make in the chat are kept here. To keep another answer, click Save to Files under it.</p>}
              {files.map((f) => (
                <div key={f.file_uid} className="chat-row">
                  <button type="button" className="chat-open" onClick={() => open(f.file_uid)} title={f.title}>
                    <span className="chat-title">{f.title}</span>
                    <span className="chat-time">{FILE_KINDS[f.kind]} · {new Date(f.updated_at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</span>
                  </button>
                  <button type="button" className="btn-ghost" style={{ padding: '4px' }} onClick={() => remove(f)} aria-label={`Delete file: ${f.title}`}>
                    <Trash2 style={{ width: 13, height: 13 }} />
                  </button>
                </div>
              ))}
            </section>
          </div>
        )}
      </div>
    </div>
  )
}
