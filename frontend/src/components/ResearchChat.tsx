import React, { Suspense, lazy, useRef, useEffect } from 'react'
import { AgentStep, ChatMessage, ChatMode, Citation, NewNote, Paper, Plan, PlanStep, Tool } from '../types.ts'
import { AgentSteps } from './AgentSteps.tsx'
import { CitationContext } from './CitationMark.tsx'
import { MarkdownText } from './MarkdownText.tsx'
import { NoteForm } from './NoteForm.tsx'
import { PanelErrorBoundary } from './PanelErrorBoundary.tsx'
import { PaperSuggestions } from './PaperSuggestions.tsx'
import { PlanCard } from './PlanCard.tsx'
import { SaveFile } from './SaveFile.tsx'
import { SourceList } from './SourceList.tsx'
import { TOOLS } from './ToolsDialog.tsx'
import { splitByUse } from '../citations.ts'
import { figuresOf } from '../figures.ts'
import { askedBefore, literatureOffer } from '../literature.ts'
import { MODES, TASKS, autoChoice } from '../tasks.ts'
import { Send, Bot, User, Sparkles, Network, X, Loader2, Search, Square } from 'lucide-react'

const Figures = lazy(() => import('./Figures.tsx'))

interface ResearchChatProps {
  messages: ChatMessage[]
  activeLibraryName: string
  selectedPaper: Paper | null
  indexedPapers: Paper[]
  onClearPaperFilter: () => void
  input: string
  onInputChange: (text: string) => void
  onSendMessage: (text: string) => void
  /** The mode of the question that is being answered, or null. */
  runningMode: ChatMode | null
  mode: ChatMode
  onModeChange: (mode: (typeof MODES)[number]['id']) => void
  onOpenTool: (tool: Tool) => void
  liveSteps: AgentStep[]
  onStop: () => void
  papers: Paper[]
  /** Papers added from arXiv on this page: suggestion id to paper id. */
  addedPapers: Record<string, string>
  onFindPapers: (question: string) => void
  onAddPaper: (suggestion: Citation) => Promise<void>
  onAskAgain: (question: string) => void
  /** Asks again without using the remembered answer. */
  onSearchAgain: (question: string) => void
  onSaveNote: (note: NewNote) => Promise<void>
  /** Keeps a comparison or a list of gaps as a file, and returns its id. */
  onSaveFile: (answer: ChatMessage) => Promise<string>
  onOpenFile: (fileUid: string) => void
  onRunPlan: (plan: Plan, steps: PlanStep[]) => void
  onCancelPlan: (plan: Plan) => void
  /** The user says what an unclear question means. */
  onClarify: (question: string, meaning: string) => void
  graphShownFor: number | null
  onShowGraph: (messageIndex: number) => void
  paperTitle: (source: Citation) => string
  openSource: Citation | null
  onOpenSource: (source: Citation) => void
}

const WAITING: Record<ChatMode, string> = {
  auto: 'Choosing how to answer...',
  agent: 'Planning the search...',
  plan: 'Writing a plan...',
  compare: 'Reading the papers...',
  gaps: 'Reading the papers...',
  review: 'Choosing what to ask every paper...',
  literature: 'Choosing words to search arXiv with...',
}

// Errors and "Stopped." have no kind and no sources, so only an answer with sources or from the web gets a note.
const canNote = (m: ChatMessage) => m.kind !== 'literature' && Boolean(m.citations?.length)

const AnswerFigures: React.FC<Pick<ResearchChatProps, 'paperTitle' | 'onOpenSource'> & { message: ChatMessage }> = ({ message, ...shared }) => {
  const { named, others } = figuresOf(message.content, message.citations ?? [])
  if (named.length + others.length === 0) return null
  return (
    <PanelErrorBoundary>
      <Suspense fallback={null}>
        {named.length > 0 && <Figures figures={named} {...shared} />}
        {others.length > 0 && (
          <details className="other-figures">
            <summary>{named.length > 0 ? 'Other figures' : 'Figures'} in the cited passages ({others.length})</summary>
            <Figures figures={others} {...shared} />
          </details>
        )}
      </Suspense>
    </PanelErrorBoundary>
  )
}

const citedPapers = (m: ChatMessage, papers: Paper[]) => {
  const cited = new Set(splitByUse(m.content, m.citations ?? []).cited.map((c) => c.paper_uid))
  return papers.filter((p) => cited.has(p.paper_uid))
}

export const ResearchChat: React.FC<ResearchChatProps> = ({
  messages,
  activeLibraryName,
  selectedPaper,
  indexedPapers,
  onClearPaperFilter,
  input,
  onInputChange,
  onSendMessage,
  runningMode,
  mode,
  onModeChange,
  onOpenTool,
  liveSteps,
  onStop,
  papers,
  addedPapers,
  onFindPapers,
  onAddPaper,
  onAskAgain,
  onSearchAgain,
  onSaveNote,
  onSaveFile,
  onOpenFile,
  onRunPlan,
  onCancelPlan,
  onClarify,
  graphShownFor,
  onShowGraph,
  paperTitle,
  openSource,
  onOpenSource,
}) => {
  const isLoading = runningMode !== null
  const indexedCount = indexedPapers.length
  const findsPapers = mode === 'literature'
  const canSend = input.trim() !== ''
  const bottomRef = useRef<HTMLDivElement | null>(null)

  const scrollKey = `${messages.length}-${isLoading}-${liveSteps.length}`
  useEffect(() => {
    if (scrollKey) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
    }
  }, [scrollKey])

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!canSend || isLoading) return
    onSendMessage(input.trim())
  }

  return (
    <div className="panel" style={{ height: '100%' }}>
      <div className="panel-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
          <div
            style={{
              width: 28,
              height: 28,
              borderRadius: '8px',
              background: 'rgba(31, 100, 120, 0.12)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            <Bot style={{ width: 15, height: 15, color: 'var(--accent-cyan)' }} />
          </div>
          <div style={{ minWidth: 0 }}>
            <h2 style={{ fontSize: '0.875rem', fontWeight: 700, color: 'var(--text-main)' }}>
              Research Assistant
            </h2>
            <p
              style={{
                fontSize: '0.72rem',
                color: 'var(--text-dim)',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              {selectedPaper
                ? `${activeLibraryName} · Focused on: ${selectedPaper.title}`
                : indexedCount > 0
                  ? `Scoped to ${activeLibraryName} (${indexedCount} indexed paper${indexedCount > 1 ? 's' : ''})`
                  : `${activeLibraryName} · Upload a PDF on the left to begin`}
            </p>
          </div>
        </div>

        {selectedPaper && (
          <button
            type="button"
            onClick={onClearPaperFilter}
            className="btn-secondary"
            style={{ padding: '4px 10px', fontSize: '0.75rem', flexShrink: 0 }}
          >
            <X style={{ width: 12, height: 12 }} />
            <span>All papers</span>
          </button>
        )}
      </div>

      <div
        style={{
          flex: 1,
          overflowY: 'auto',
          padding: '20px',
          display: 'flex',
          flexDirection: 'column',
          gap: '18px',
        }}
      >
        {messages.length === 0 ? (
          <div
            style={{
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              textAlign: 'center',
              padding: '24px 16px',
            }}
          >
            <div
              style={{
                width: 44,
                height: 44,
                borderRadius: '12px',
                background: 'rgba(47, 107, 79, 0.12)',
                border: '1px solid rgba(47, 107, 79, 0.25)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                marginBottom: '14px',
              }}
            >
              <Sparkles style={{ width: 20, height: 20, color: 'var(--accent-primary)' }} />
            </div>
            <h3 style={{ fontSize: '1rem', fontWeight: 700, color: 'var(--text-main)', marginBottom: '6px' }}>
              {findsPapers ? 'Find papers on arXiv' : indexedCount > 0 ? 'Ask anything about your papers' : 'Start by adding a paper'}
            </h3>
            <p style={{ fontSize: '0.8125rem', color: 'var(--text-muted)', maxWidth: '420px', marginBottom: '20px' }}>
              {findsPapers
                ? 'Name a topic or ask a question. You get up to five papers with a reason, and choose which ones to add.'
                : indexedCount > 0
                ? 'Ask below, or start with a tool. Every answer leads to a page in your papers.'
                : 'Drop a research PDF in the panel on the left, or ask here for papers on a topic.'}
            </p>

            {indexedCount > 0 && !findsPapers && (
              <div className="tools">
                {TOOLS.map(({ id, icon: Icon, does }) => (
                  <button type="button" key={id} className="tool" onClick={() => onOpenTool(id)}>
                    <Icon style={{ width: 18, height: 18, color: 'var(--accent-cyan)' }} />
                    <strong>{TASKS[id].title}</strong>
                    <span>{does}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          messages.map((m, idx) => {
            const msgKey = String(m.id ?? `${m.role}-${m.created_at}-${idx}`)
            const isUser = m.role === 'user'
            const question = messages[idx - 1]?.content ?? ''
            const offer = question ? literatureOffer(m) : null

            return (
              <div
                key={msgKey}
                style={{
                  display: 'flex',
                  gap: '12px',
                  alignItems: 'flex-start',
                  flexDirection: isUser ? 'row-reverse' : 'row',
                }}
              >
                <div
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: '8px',
                    background: isUser ? 'var(--accent-primary)' : 'rgba(31, 100, 120, 0.12)',
                    border: isUser ? 'none' : '1px solid rgba(31, 100, 120, 0.25)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                    marginTop: 2,
                  }}
                >
                  {isUser ? (
                    <User style={{ width: 14, height: 14, color: '#fff' }} />
                  ) : (
                    <Bot style={{ width: 14, height: 14, color: 'var(--accent-cyan)' }} />
                  )}
                </div>

                <div
                  style={{
                    maxWidth: isUser ? '78%' : '88%',
                    background: isUser ? 'rgba(47, 107, 79, 0.16)' : 'var(--bg-surface)',
                    border: isUser ? '1px solid rgba(47, 107, 79, 0.35)' : '1px solid var(--border-subtle)',
                    borderRadius: '12px',
                    padding: isUser ? '10px 14px' : '14px 16px',
                  }}
                >
                  {m.steps && m.steps.length > 0 && (
                    <details style={{ marginBottom: '10px' }}>
                      <summary style={{ cursor: 'pointer', fontSize: '0.75rem', color: 'var(--text-dim)', marginBottom: '6px' }}>
                        {autoChoice(m.steps) && `Auto chose ${autoChoice(m.steps)} · `}
                        {m.steps.length} step{m.steps.length > 1 ? 's' : ''}
                        {m.cost !== undefined && ` · $${m.cost.toFixed(4)}`}
                        {m.stopped && ` · stopped at the ${m.stopped === 'cost' ? 'cost' : 'search'} limit`}
                      </summary>
                      <AgentSteps steps={m.steps} />
                    </details>
                  )}
                  {m.remembered_at && (
                    <p className="web-note">
                      You asked this before, about the same papers. This is the answer from {new Date(m.remembered_at).toLocaleString()}.{' '}
                      <button type="button" className="btn-ghost" disabled={isLoading} onClick={() => onSearchAgain(question)}>Search again</button>
                    </p>
                  )}
                  {m.kind === 'web' && <p className="web-note">Your project does not cover this. The explanation below is from the web, not from your papers.</p>}
                  {isUser ? (
                    <div style={{ fontSize: '1rem', color: 'var(--text-main)', whiteSpace: 'pre-wrap' }}>
                      {m.content}
                    </div>
                  ) : (
                    <CitationContext.Provider value={{ citations: m.citations ?? [], paperTitle, onOpenSource }}>
                      <MarkdownText content={m.content} />
                    </CitationContext.Provider>
                  )}

                  {m.kind === 'plan' && m.plan && (
                    <PlanCard
                      key={m.plan.uid}
                      plan={m.plan}
                      paperName={(uid) => papers.find((p) => p.paper_uid === uid)?.title ?? 'a removed paper'}
                      disabled={isLoading}
                      onRun={(steps) => m.plan && onRunPlan(m.plan, steps)}
                      onCancel={() => m.plan && onCancelPlan(m.plan)}
                    />
                  )}

                  {m.kind === 'clarify' && (
                    <div role="group" aria-label="What do you mean?" className="plan-actions" style={{ marginTop: '12px' }}>
                      {m.options?.map((option) => (
                        <button type="button" key={option} className="btn-secondary" disabled={isLoading || idx < messages.length - 1} onClick={() => onClarify(question, option)}>
                          {option}
                        </button>
                      ))}
                    </div>
                  )}

                  {m.kind === 'literature' && (
                    <PaperSuggestions
                      suggestions={m.citations ?? []}
                      papers={papers}
                      added={addedPapers}
                      libraryName={activeLibraryName}
                      onAdd={onAddPaper}
                      onAskAgain={askedBefore(messages, idx) ? () => onAskAgain(question) : undefined}
                      disabled={isLoading}
                    />
                  )}

                  {!isUser && m.kind !== 'literature' && m.citations && m.citations.length > 0 && (
                    <AnswerFigures message={m} paperTitle={paperTitle} onOpenSource={onOpenSource} />
                  )}

                  {!isUser && m.kind !== 'literature' && m.citations && m.citations.length > 0 && (
                    <div className="sources">
                      <span style={{ fontSize: '0.8125rem', color: 'var(--text-dim)' }}>Sources</span>
                      {m.subgraph && m.subgraph.nodes.length > 0 && (
                        <button
                          type="button"
                          onClick={() => onShowGraph(idx)}
                          aria-pressed={graphShownFor === idx}
                          className={`pill ${graphShownFor === idx ? 'pill-indigo' : ''}`}
                          style={{ cursor: 'pointer', marginLeft: 'auto' }}
                        >
                          <Network style={{ width: 11, height: 11 }} /> Graph
                        </button>
                      )}
                      <SourceList content={m.content} citations={m.citations} paperTitle={paperTitle} openSource={openSource} onOpenSource={onOpenSource} />
                    </div>
                  )}

                  {(m.file_uid || (m.task && canNote(m))) && <SaveFile fileUid={m.file_uid} onSave={() => onSaveFile(m)} onOpen={onOpenFile} />}

                  {!isUser && question && canNote(m) && (
                    <NoteForm
                      papers={citedPapers(m, papers)}
                      onSave={(text) => onSaveNote({ text, question, paper_uids: citedPapers(m, papers).map((p) => p.paper_uid) })}
                    />
                  )}

                  {offer && (
                    <div className="arxiv-offer">
                      {offer === 'suggested' && <span>{m.kind === 'web' ? 'Want to go deeper?' : 'Your project does not seem to cover this.'}</span>}
                      <button type="button" className={offer === 'suggested' ? 'btn-primary' : 'btn-ghost'} disabled={isLoading} onClick={() => onFindPapers(question)}>
                        <Search style={{ width: 13, height: 13 }} /> Find papers on arXiv
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )
          })
        )}

        {runningMode && (
          <div style={{ display: 'flex', gap: '12px', alignItems: liveSteps.length > 0 ? 'flex-start' : 'center' }}>
            <div
              style={{
                width: 28,
                height: 28,
                flexShrink: 0,
                borderRadius: '8px',
                background: 'rgba(31, 100, 120, 0.12)',
                border: '1px solid rgba(31, 100, 120, 0.25)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Loader2 className="spin" style={{ width: 14, height: 14, color: 'var(--accent-cyan)' }} />
            </div>
            {liveSteps.length > 0 ? (
              <AgentSteps steps={liveSteps} />
            ) : (
              <span style={{ fontSize: '0.8125rem', color: 'var(--text-muted)' }}>
                {runningMode && WAITING[runningMode]}
              </span>
            )}
          </div>
        )}

        <div ref={bottomRef} />
      </div>

      <div role="group" aria-label="Answer mode" style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', padding: '10px 16px 0' }}>
        {MODES.map(({ id, label, hint }) => (
          <button
            type="button"
            key={id}
            onClick={() => onModeChange(id)}
            disabled={isLoading}
            aria-pressed={mode === id}
            title={hint}
            className={`pill ${mode === id ? 'pill-cyan' : ''}`}
            style={{ cursor: 'pointer' }}
          >
            {label}
          </button>
        ))}
      </div>

      <form
        onSubmit={handleSubmit}
        style={{
          padding: '12px 16px',
          borderTop: '1px solid var(--border-subtle)',
          display: 'flex',
          gap: '8px',
          background: 'var(--bg-secondary)',
        }}
      >
        <input
          type="text"
          value={input}
          onChange={(e) => onInputChange(e.target.value)}
          placeholder={
            findsPapers
              ? 'What should the papers be about?'
              : indexedCount > 0
              ? 'Ask a question about your papers...'
              : 'Upload a PDF, or ask for papers on a topic...'
          }
          disabled={isLoading}
          className="input-field"
          style={{ flex: 1 }}
        />
        {isLoading ? (
          <button type="button" onClick={onStop} className="btn-secondary" style={{ padding: '9px 14px' }} title="Stop">
            <Square style={{ width: 15, height: 15 }} />
          </button>
        ) : (
          <button
            type="submit"
            disabled={!canSend}
            className="btn-primary"
            style={{ padding: '9px 14px' }}
            title="Send question"
          >
            <Send style={{ width: 15, height: 15 }} />
          </button>
        )}
      </form>
    </div>
  )
}
