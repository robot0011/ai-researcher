import React, { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, BookOpenText, Loader2, Square, Trash2 } from 'lucide-react'
import { deleteReview, listReviews, readReview, writeReview } from '../api.ts'
import { REVIEW_PAPERS, countProblem } from '../tasks.ts'
import { AgentStep, Citation, Paper, Review } from '../types.ts'
import { AgentSteps } from './AgentSteps.tsx'
import { PaperPicker } from './PaperPicker.tsx'
import { ReviewText } from './ReviewText.tsx'

interface ReviewPageProps {
  libraryUid: string
  libraryName: string
  indexedPapers: Paper[]
  openUid: string | null
  onOpen: (uid: string | null) => void
  paperTitle: (source: Citation) => string
  onOpenSource: (source: Citation) => void
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Writes, lists and shows the literature reviews of one library. */
export const ReviewPage: React.FC<ReviewPageProps> = ({ libraryUid, libraryName, indexedPapers, openUid, onOpen, paperTitle, onOpenSource }) => {
  const [topic, setTopic] = useState('')
  // Null until the user picks: a review is about the whole library if it is small enough.
  const [chosen, setChosen] = useState<string[] | null>(null)
  const [steps, setSteps] = useState<AgentStep[]>([])
  const [isWriting, setIsWriting] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const running = useRef<AbortController | null>(null)
  const queries = useQueryClient()

  // Leaving the library stops the reading, and with it the spending.
  useEffect(() => () => running.current?.abort(), [])

  const { data: reviews = [], error: listError } = useQuery({ queryKey: ['reviews', libraryUid], queryFn: () => listReviews(libraryUid) })
  const { data: review, error: readError } = useQuery({
    queryKey: ['review', openUid],
    queryFn: () => readReview(openUid as string),
    enabled: openUid !== null,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  })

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
      const written = await writeReview({ library_uid: libraryUid, topic: topic.trim(), paper_uids: picked }, stop.signal, setSteps)
      if (stop.signal.aborted) return
      queries.setQueryData(['review', written.review_uid], written)
      setTopic('')
      onOpen(written.review_uid)
    } catch (error) {
      if (!stop.signal.aborted) setFailure(messageOf(error))
    } finally {
      if (running.current === stop) setIsWriting(false)
      void queries.invalidateQueries({ queryKey: ['reviews', libraryUid] })
    }
  }

  const stopWriting = () => {
    running.current?.abort()
    setIsWriting(false)
  }

  const remove = async ({ review_uid: uid, topic: name }: Pick<Review, 'review_uid' | 'topic'>) => {
    if (!window.confirm(`Delete the review "${name}"? This cannot be undone.`)) return
    setFailure(null)
    try {
      await deleteReview(uid)
      if (openUid === uid) onOpen(null)
    } catch (error) {
      setFailure(messageOf(error))
    }
    await queries.invalidateQueries({ queryKey: ['reviews', libraryUid] })
  }

  const problem = failure ?? (openUid ? readError?.message : listError?.message)

  return (
    <div className="panel" style={{ height: '100%' }}>
      <div className="panel-header">
        <div className="review-head">
          <BookOpenText style={{ width: 16, height: 16, color: 'var(--accent-cyan)', flexShrink: 0 }} />
          <h2>Literature reviews</h2>
          <span>{libraryName}</span>
        </div>
        {openUid && (
          <div style={{ display: 'flex', gap: '6px', flexShrink: 0 }}>
            <button type="button" className="btn-secondary" onClick={() => onOpen(null)}>
              <ArrowLeft style={{ width: 13, height: 13 }} /> All reviews
            </button>
            {review && (
              <button type="button" className="btn-ghost" onClick={() => remove(review)} aria-label="Delete this review" title="Delete this review">
                <Trash2 style={{ width: 14, height: 14 }} />
              </button>
            )}
          </div>
        )}
      </div>

      <div className="review-scroll">
        {problem && <p role="alert" className="review-problem">{problem}</p>}

        {openUid ? (
          review ? <ReviewText review={review} paperTitle={paperTitle} onOpenSource={onOpenSource} /> : !readError && <p className="review-quiet">Loading the review...</p>
        ) : (
          <div className="review-column">
            <form onSubmit={write} className="review-form">
              <label htmlFor="review-topic">What should the review be about?</label>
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
                <PaperPicker limits={REVIEW_PAPERS} papers={indexedPapers} picked={picked} onChange={setChosen} disabled={isWriting} />
              ) : (
                <p className="review-quiet">A review needs at least two papers. Add them in the panel on the left.</p>
              )}
              <div className="review-actions">
                {isWriting ? (
                  <button type="button" className="btn-secondary" onClick={stopWriting}><Square style={{ width: 13, height: 13 }} /> Stop</button>
                ) : (
                  <button type="submit" className="btn-primary" disabled={!canWrite}>Write review</button>
                )}
                <span>Every paper is read twice, so 20 papers take a minute or two.</span>
              </div>
            </form>

            {isWriting && (
              <section className="review-progress" aria-label="Progress">
                {steps.length > 0 ? <AgentSteps steps={steps} /> : <p className="review-quiet"><Loader2 className="spin" style={{ width: 13, height: 13 }} /> Starting...</p>}
              </section>
            )}

            <section className="review-list">
              <h3>Saved reviews</h3>
              {reviews.length === 0 && <p className="review-quiet">Reviews of this library are kept here.</p>}
              {reviews.map((r) => (
                <div key={r.review_uid} className="chat-row">
                  <button type="button" className="chat-open" onClick={() => onOpen(r.review_uid)} title={r.topic}>
                    <span className="chat-title">{r.topic}</span>
                    <span className="chat-time">{new Date(r.created_at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</span>
                  </button>
                  <button type="button" className="btn-ghost" style={{ padding: '4px' }} onClick={() => remove(r)} aria-label={`Delete review: ${r.topic}`}>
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
