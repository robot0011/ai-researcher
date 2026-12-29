import React, { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Loader2, Plus, Square, Trash2 } from 'lucide-react'
import { deleteFile, listFiles, readFile, writeReview } from '../api.ts'
import { FILE_KINDS, REVIEW_PAPERS, countProblem } from '../tasks.ts'
import { AgentStep, Citation, FileSummary, Paper, ProjectFile } from '../types.ts'
import { AgentSteps } from './AgentSteps.tsx'
import { FileView } from './FileView.tsx'
import { PaperPicker } from './PaperPicker.tsx'

interface FilesPageProps {
  libraryUid: string
  indexedPapers: Paper[]
  openUid: string | null
  onOpen: (uid: string | null) => void
  onUnsaved: (has: boolean) => void
  paperTitle: (source: Citation) => string
  onOpenSource: (source: Citation) => void
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Lists and shows the files of one project, and writes its literature reviews. */
export const FilesPage: React.FC<FilesPageProps> = ({ libraryUid, indexedPapers, openUid, onOpen, onUnsaved, paperTitle, onOpenSource }) => {
  const [isNew, setIsNew] = useState(false)
  const [topic, setTopic] = useState('')
  // Null until the user picks: a review is about the whole project if it is small enough.
  const [chosen, setChosen] = useState<string[] | null>(null)
  const [included, setIncluded] = useState<string[]>([])
  const [steps, setSteps] = useState<AgentStep[]>([])
  const [isWriting, setIsWriting] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const running = useRef<AbortController | null>(null)
  const queries = useQueryClient()

  // Leaving the project stops the reading, and with it the spending.
  useEffect(() => () => running.current?.abort(), [])

  const { data: files = [], error: listError } = useQuery({ queryKey: ['files', libraryUid], queryFn: () => listFiles(libraryUid) })
  const { data: file, error: readError } = useQuery({
    queryKey: ['file', openUid],
    queryFn: () => readFile(openUid as string),
    enabled: openUid !== null,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  })

  const usable = files.filter((f) => f.kind !== 'review')
  const uids = indexedPapers.map((p) => p.paper_uid)
  const picked = chosen ? chosen.filter((uid) => uids.includes(uid)) : uids.length <= REVIEW_PAPERS.max ? uids : []
  const canWrite = topic.trim() !== '' && countProblem(REVIEW_PAPERS, picked.length) === null

  const write = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!canWrite || isWriting) return
    const stop = new AbortController()
    running.current = stop
    setFailure(null)
    setSteps([])
    setIsWriting(true)
    try {
      const written = await writeReview({ library_uid: libraryUid, topic: topic.trim(), paper_uids: picked, file_uids: included.filter((uid) => usable.some((f) => f.file_uid === uid)) }, stop.signal, setSteps)
      if (stop.signal.aborted) return
      queries.setQueryData(['file', written.file_uid], written)
      setTopic('')
      setIncluded([])
      setIsNew(false)
      onOpen(written.file_uid)
    } catch (error) {
      if (!stop.signal.aborted) setFailure(messageOf(error))
    } finally {
      if (running.current === stop) setIsWriting(false)
      void queries.invalidateQueries({ queryKey: ['files', libraryUid] })
    }
  }

  const stopWriting = () => {
    running.current?.abort()
    setIsWriting(false)
  }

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
      <div className="panel-header" style={{ padding: '10px 16px' }}>
        {openUid && (
          <>
            <button type="button" className="btn-secondary" onClick={close}>
              <ArrowLeft style={{ width: 13, height: 13 }} /> All files
            </button>
            {file && (
              <button type="button" className="btn-ghost" onClick={() => remove(file)} aria-label="Delete this file" title="Delete this file">
                <Trash2 style={{ width: 14, height: 14 }} />
              </button>
            )}
          </>
        )}
        {!openUid && (
          <button type="button" className="btn-secondary" style={{ flexShrink: 0 }} onClick={() => setIsNew(!isNew)}>
            {isNew ? <ArrowLeft style={{ width: 13, height: 13 }} /> : isWriting ? <Loader2 className="spin" style={{ width: 13, height: 13 }} /> : <Plus style={{ width: 13, height: 13 }} />}
            {isNew ? 'All files' : isWriting ? 'Writing a review...' : 'New literature review'}
          </button>
        )}
      </div>

      <div className="review-scroll">
        {problem && <p role="alert" className="review-problem">{problem}</p>}

        {openUid ? (
          file ? <FileView key={file.file_uid} file={file} onChanged={show} onUnsaved={trackUnsaved} paperTitle={paperTitle} onOpenSource={onOpenSource} /> : !readError && <p className="review-quiet">Loading the file...</p>
        ) : !isNew ? (
          <div className="review-column">
            <section className="file-list" aria-label="Saved files">
              {files.length === 0 && <p className="review-quiet">Nothing is saved in this project yet. Use "Save to Files" under an answer of Compare or Gaps, or write a literature review with the button above.</p>}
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
        ) : (
          <div className="review-column">
            <form onSubmit={write} className="review-form">
              <h3>New literature review</h3>
              <label htmlFor="review-topic">What should it be about?</label>
              <textarea
                id="review-topic"
                className="input-field"
                rows={2}
                maxLength={300}
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                placeholder="When does retrieval make the answers of a language model worse?"
                disabled={isWriting}
              />
              {indexedPapers.length >= REVIEW_PAPERS.min ? (
                <PaperPicker max={REVIEW_PAPERS.max} problem={countProblem(REVIEW_PAPERS, picked.length)} papers={indexedPapers} picked={picked} onChange={setChosen} disabled={isWriting} />
              ) : (
                <p className="review-quiet">A review needs at least two papers. Add them in the panel on the left.</p>
              )}
              {usable.length > 0 && (
                <fieldset className="file-choice" disabled={isWriting}>
                  <legend>Put these files in the review, as they are</legend>
                  {usable.map((f) => (
                    <label key={f.file_uid}>
                      <input
                        type="checkbox"
                        checked={included.includes(f.file_uid)}
                        disabled={!included.includes(f.file_uid) && included.length >= 10}
                        onChange={(e) => setIncluded(e.target.checked ? [...included, f.file_uid] : included.filter((uid) => uid !== f.file_uid))}
                      />
                      <span>{f.title}</span> <span className="chat-time">{FILE_KINDS[f.kind]}</span>
                    </label>
                  ))}
                </fieldset>
              )}
              <div className="review-actions">
                {isWriting ? (
                  <button type="button" className="btn-secondary" onClick={stopWriting}><Square style={{ width: 13, height: 13 }} /> Stop</button>
                ) : (
                  <button type="submit" className="btn-primary" disabled={!canWrite}>Write review</button>
                )}
                <span>Every paper is read twice, so 20 papers take several minutes.</span>
              </div>
            </form>

            {isWriting && (
              <section className="review-progress" aria-label="Progress">
                {steps.length > 0 ? <AgentSteps steps={steps} /> : <p className="review-quiet"><Loader2 className="spin" style={{ width: 13, height: 13 }} /> Starting...</p>}
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
