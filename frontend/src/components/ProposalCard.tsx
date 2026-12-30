import React, { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { answerPart, suggestPart, writeProposal } from '../api.ts'
import { ChatMessage, Proposal, ProposalPart } from '../types.ts'
import { CitationMark } from './CitationMark.tsx'

/** In the order of the API, which decides when the plan is complete. */
const PARTS: { id: ProposalPart; name: string; asks: string }[] = [
  { id: 'question', name: 'Research question', asks: 'What question should the research answer?' },
  { id: 'hypothesis', name: 'Hypothesis', asks: 'What do you expect to find?' },
  { id: 'method', name: 'Method', asks: 'What will you build or change, and compare it with?' },
  { id: 'evaluation', name: 'Data, baselines and metrics', asks: 'How will you test it: which data, baselines and metrics?' },
  { id: 'limits', name: 'Time, tools and cost', asks: 'How much time, which tools and what budget do you have? Only you know this, so there are no suggestions.' },
]

interface ProposalCardProps {
  proposal: Proposal
  onChange: (answer: ChatMessage) => void
}

const Sources: React.FC<{ numbers: number[] }> = ({ numbers }) => numbers.map((n) => <CitationMark key={n} title={String(n)}>{n}</CitationMark>)

/** Asks for the parts of a research plan one at a time. The user can answer before the suggestions are there. */
export const ProposalCard: React.FC<ProposalCardProps> = ({ proposal: { uid, answers, suggestions }, onChange }) => {
  const [editing, setEditing] = useState<ProposalPart | null>(null)
  const [draft, setDraft] = useState('')
  const [working, setWorking] = useState<'answer' | 'write' | null>(null)
  const [error, setError] = useState<string | null>(null)

  const place = editing ? PARTS.findIndex((p) => p.id === editing) : PARTS.findIndex((p) => !answers[p.id])
  const part = PARTS[place] ?? null
  const options = part && suggestions[part.id]
  const asksAi = part !== null && part.id !== 'limits'
  const asked = useQuery({
    // Other earlier answers need other suggestions.
    queryKey: ['suggest', uid, part?.id, PARTS.slice(0, Math.max(place, 0)).map((p) => answers[p.id]?.text)],
    queryFn: async () => {
      if (part) onChange(await suggestPart(uid, part.id))
      return true
    },
    enabled: asksAi && !options,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })

  const attempt = async (what: 'answer' | 'write', run: () => Promise<ChatMessage>) => {
    setError(null)
    setWorking(what)
    try {
      onChange(await run())
      setEditing(null)
      setDraft('')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setWorking(null)
    }
  }
  const answer = (given: { text: string | null; suggestion?: number }) => part && attempt('answer', () => answerPart(uid, part.id, given))
  const isBusy = working !== null

  return (
    <div className="plan proposal">
      <ol>
        {PARTS.filter((p) => answers[p.id] && p.id !== editing).map((p) => {
          const known = answers[p.id]
          return (
            <li key={p.id}>
              <div>
                <strong>{p.name}</strong>
                <p>{known?.text ?? 'Not decided yet'} <Sources numbers={known?.sources ?? []} /></p>
                {known?.text && <span className="plan-note">{known.from === 'ai' ? 'Suggested by the AI, chosen by you' : 'Your own words'}</span>}
              </div>
              <button type="button" className="btn-ghost" disabled={isBusy} aria-label={`Change: ${p.name}`} onClick={() => { setEditing(p.id); setDraft(known?.text ?? '') }}>Change</button>
            </li>
          )
        })}
      </ol>

      {part ? (
        <form aria-label={part.name} onSubmit={(e) => { e.preventDefault(); if (draft.trim() && !isBusy) void answer({ text: draft }) }}>
          <label htmlFor={`${uid}-${part.id}`} className="plan-title">{place + 1} of {PARTS.length}. {part.asks}</label>
          {options?.map((option, i) => (
            <div key={option.text} className="proposal-option">
              <button type="button" className="btn-secondary" disabled={isBusy} onClick={() => answer({ text: null, suggestion: i })}>{option.text}</button>
              <Sources numbers={option.sources} />
              {option.tested?.map((t) => <p key={t.text} className="plan-note"><strong>Already tested close to this.</strong> {t.text} <Sources numbers={[t.source]} /></p>)}
              {option.tested === null && <p className="plan-note">Not checked: a paper may already have tested this.</p>}
            </div>
          ))}
          {asksAi && (
            <p className="plan-note" role="status">
              {asked.isFetching ? <><Loader2 className="spin" aria-hidden style={{ width: 12, height: 12 }} /> The AI is looking for suggestions in your papers. You can already write your own answer.</>
                : asked.error ? <>No suggestions this time: {asked.error.message} <button type="button" className="link-button" onClick={() => asked.refetch()}>Try again</button></>
                : options?.length === 0 ? <>No suggestion passed the checks. Write your own, or <button type="button" className="link-button" onClick={() => asked.refetch()}>ask again</button>.</>
                : options && 'Pick a suggestion of the AI, or write your own answer.'}
            </p>
          )}
          <textarea id={`${uid}-${part.id}`} className="input-field" rows={3} maxLength={2000} value={draft} disabled={isBusy} onChange={(e) => setDraft(e.target.value)} />
          <div className="plan-actions">
            <button type="submit" className="btn-primary" disabled={isBusy || !draft.trim()}>Use my answer</button>
            {part.id !== 'question' && <button type="button" className="btn-secondary" disabled={isBusy} onClick={() => answer({ text: null })}>I do not know yet</button>}
            {editing && <button type="button" className="btn-ghost" disabled={isBusy} onClick={() => { setEditing(null); setDraft('') }}>Cancel</button>}
          </div>
        </form>
      ) : (
        <div className="plan-actions">
          <button type="button" className="btn-primary" disabled={isBusy} onClick={() => attempt('write', () => writeProposal(uid))}>
            {working === 'write' && <Loader2 className="spin" aria-hidden style={{ width: 14, height: 14 }} />} Write research plan
          </button>
          <span className="plan-note" role="status">{working === 'write' ? 'Writing. This can take a minute or two.' : 'Every part has an answer.'}</span>
        </div>
      )}
      {error && <p role="alert" className="review-problem">{error}</p>}
    </div>
  )
}
