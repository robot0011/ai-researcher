import React, { useState, useRef, useEffect } from 'react'
import { AgentStep, ChatMessage, ChatMode, Citation, Paper } from '../types.ts'
import { AgentSteps } from './AgentSteps.tsx'
import { MarkdownText } from './MarkdownText.tsx'
import { Send, Bot, User, Sparkles, Network, Quote, X, Loader2, Globe, Square } from 'lucide-react'

interface ResearchChatProps {
  messages: ChatMessage[]
  activeLibraryName: string
  selectedPaper: Paper | null
  indexedCount: number
  onClearPaperFilter: () => void
  onSendMessage: (text: string) => void
  isLoading: boolean
  mode: ChatMode
  onModeChange: (mode: ChatMode) => void
  liveSteps: AgentStep[]
  onStop: () => void
}

const MODES: { id: ChatMode; label: string; hint: string }[] = [
  { id: 'agent', label: 'Agent', hint: 'Plans its own searches in your papers, the graph and arXiv. Slower.' },
  { id: 'quick', label: 'Quick', hint: 'One search in your papers, then an answer.' },
]

export const ResearchChat: React.FC<ResearchChatProps> = ({
  messages,
  activeLibraryName,
  selectedPaper,
  indexedCount,
  onClearPaperFilter,
  onSendMessage,
  isLoading,
  mode,
  onModeChange,
  liveSteps,
  onStop,
}) => {
  const [input, setInput] = useState('')
  const [openCitations, setOpenCitations] = useState<Record<string, Citation | null>>({})
  const bottomRef = useRef<HTMLDivElement | null>(null)

  const scrollKey = `${messages.length}-${isLoading}-${liveSteps.length}`
  useEffect(() => {
    if (scrollKey) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
    }
  }, [scrollKey])

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!input.trim() || isLoading) return
    onSendMessage(input.trim())
    setInput('')
  }

  const toggleCitation = (msgKey: string, citation: Citation) => {
    setOpenCitations((prev) => {
      const current = prev[msgKey]
      const isSame = current?.chunk_uid === citation.chunk_uid
      return { ...prev, [msgKey]: isSame ? null : citation }
    })
  }

  const samplePrompts = [
    'What is the main contribution and methodology of this paper?',
    'What datasets and evaluation metrics are used?',
    'Summarize the key limitations and future work.',
  ]

  return (
    <div className="panel" style={{ height: '100%' }}>
      <div className="panel-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
          <div
            style={{
              width: 28,
              height: 28,
              borderRadius: '8px',
              background: 'rgba(34, 211, 238, 0.12)',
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
                background: 'rgba(99, 102, 241, 0.12)',
                border: '1px solid rgba(99, 102, 241, 0.25)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                marginBottom: '14px',
              }}
            >
              <Sparkles style={{ width: 20, height: 20, color: '#a5b4fc' }} />
            </div>
            <h3 style={{ fontSize: '1rem', fontWeight: 700, color: 'var(--text-main)', marginBottom: '6px' }}>
              {indexedCount > 0 ? 'Ask anything about your papers' : 'Start by uploading a paper'}
            </h3>
            <p style={{ fontSize: '0.8125rem', color: 'var(--text-muted)', maxWidth: '420px', marginBottom: '20px' }}>
              {indexedCount > 0
                ? 'Answers combine knowledge graph traversal and vector retrieval with verifiable page citations.'
                : 'Drop a research PDF in the Papers panel on the left. Once indexed, you can ask questions here.'}
            </p>

            {indexedCount > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', width: '100%', maxWidth: '440px' }}>
                {samplePrompts.map((prompt) => (
                  <button
                    type="button"
                    key={prompt}
                    onClick={() => onSendMessage(prompt)}
                    className="btn-secondary"
                    style={{
                      justifyContent: 'flex-start',
                      textAlign: 'left',
                      fontSize: '0.8rem',
                      padding: '10px 14px',
                      borderRadius: '10px',
                    }}
                  >
                    <Sparkles style={{ width: 13, height: 13, color: '#818cf8', flexShrink: 0 }} />
                    <span>{prompt}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          messages.map((m, idx) => {
            const msgKey = String(m.id ?? `${m.role}-${m.created_at}-${idx}`)
            const expandedCitation = openCitations[msgKey] || null
            const isUser = m.role === 'user'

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
                    background: isUser ? 'var(--accent-primary)' : 'rgba(34, 211, 238, 0.12)',
                    border: isUser ? 'none' : '1px solid rgba(34, 211, 238, 0.25)',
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
                    background: isUser ? 'rgba(99, 102, 241, 0.16)' : 'var(--bg-surface)',
                    border: isUser ? '1px solid rgba(99, 102, 241, 0.35)' : '1px solid var(--border-subtle)',
                    borderRadius: '12px',
                    padding: isUser ? '10px 14px' : '14px 16px',
                  }}
                >
                  {m.steps && m.steps.length > 0 && (
                    <details style={{ marginBottom: '10px' }}>
                      <summary style={{ cursor: 'pointer', fontSize: '0.75rem', color: 'var(--text-dim)', marginBottom: '6px' }}>
                        {m.steps.length} step{m.steps.length > 1 ? 's' : ''}
                        {m.cost !== undefined && ` · $${m.cost.toFixed(4)}`}
                        {m.stopped && ` · stopped at the ${m.stopped === 'cost' ? 'cost' : 'search'} limit`}
                      </summary>
                      <AgentSteps steps={m.steps} />
                    </details>
                  )}
                  {isUser ? (
                    <div style={{ fontSize: '0.875rem', color: 'var(--text-main)', whiteSpace: 'pre-wrap' }}>
                      {m.content}
                    </div>
                  ) : (
                    <MarkdownText content={m.content} />
                  )}

                  {!isUser && m.subgraph && m.subgraph.nodes && m.subgraph.nodes.length > 0 && (
                    <div
                      style={{
                        marginTop: '12px',
                        paddingTop: '10px',
                        borderTop: '1px solid var(--border-subtle)',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                        fontSize: '0.75rem',
                        color: 'var(--text-muted)',
                      }}
                    >
                      <Network style={{ width: 13, height: 13, color: '#818cf8' }} />
                      <span>{m.subgraph.nodes.length} graph entities referenced</span>
                    </div>
                  )}

                  {!isUser && m.citations && m.citations.length > 0 && (
                    <div
                      style={{
                        marginTop: m.subgraph?.nodes?.length ? '8px' : '12px',
                        paddingTop: m.subgraph?.nodes?.length ? '0px' : '10px',
                        borderTop: m.subgraph?.nodes?.length ? 'none' : '1px solid var(--border-subtle)',
                      }}
                    >
                      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' }}>
                        <span style={{ fontSize: '0.72rem', color: 'var(--text-dim)', marginRight: '2px' }}>
                          Sources:
                        </span>
                        {m.citations.map((c, cIdx) => {
                          const isOpen = expandedCitation?.chunk_uid === c.chunk_uid
                          return (
                            <button
                              type="button"
                              key={c.chunk_uid || `${msgKey}-cit-${cIdx}`}
                              onClick={() => toggleCitation(msgKey, c)}
                              className={`pill ${isOpen ? 'pill-emerald' : ''}`}
                              style={{ cursor: 'pointer' }}
                              title={c.via ? `Found through the graph: ${c.via.join(', ')}` : undefined}
                            >
                              <span>[{c.number}]</span>
                              {c.url ? (
                                <Globe style={{ width: 10, height: 10 }} />
                              ) : c.via ? (
                                <Network style={{ width: 10, height: 10 }} />
                              ) : (
                                <Quote style={{ width: 10, height: 10 }} />
                              )}
                              <span>{c.url ? 'arXiv' : `p.${c.page_number}`}</span>
                              {c.score !== undefined && (
                                <span style={{ color: 'var(--text-dim)' }}>{c.score.toFixed(2)}</span>
                              )}
                            </button>
                          )
                        })}
                      </div>

                      {expandedCitation && (
                        <div
                          style={{
                            marginTop: '10px',
                            padding: '10px 12px',
                            background: 'rgba(0, 0, 0, 0.28)',
                            border: '1px solid rgba(52, 211, 153, 0.25)',
                            borderRadius: '8px',
                            fontSize: '0.78rem',
                            color: 'var(--text-secondary)',
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                            <span style={{ fontWeight: 600, color: 'var(--accent-emerald)' }}>
                              {expandedCitation.url ? (
                                <a href={expandedCitation.url} target="_blank" rel="noreferrer" style={{ color: 'inherit' }}>
                                  Open on arXiv
                                </a>
                              ) : (
                                `Page ${expandedCitation.page_number} Excerpt`
                              )}
                            </span>
                            <button
                              type="button"
                              onClick={() => toggleCitation(msgKey, expandedCitation)}
                              style={{ background: 'none', border: 'none', color: 'var(--text-dim)', cursor: 'pointer' }}
                            >
                              <X style={{ width: 12, height: 12 }} />
                            </button>
                          </div>
                          <p style={{ lineHeight: 1.55, color: 'var(--text-muted)', overflowWrap: 'anywhere' }}>
                            "{expandedCitation.text}"
                          </p>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )
          })
        )}

        {isLoading && (
          <div style={{ display: 'flex', gap: '12px', alignItems: liveSteps.length > 0 ? 'flex-start' : 'center' }}>
            <div
              style={{
                width: 28,
                height: 28,
                flexShrink: 0,
                borderRadius: '8px',
                background: 'rgba(34, 211, 238, 0.12)',
                border: '1px solid rgba(34, 211, 238, 0.25)',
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
                {mode === 'agent' ? 'Planning the search...' : 'Searching and writing the answer...'}
              </span>
            )}
          </div>
        )}

        <div ref={bottomRef} />
      </div>

      <div role="group" aria-label="Answer mode" style={{ display: 'flex', gap: '6px', padding: '10px 16px 0' }}>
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
          background: 'rgba(0, 0, 0, 0.15)',
        }}
      >
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={
            indexedCount > 0
              ? 'Ask a question about your papers...'
              : 'Upload a PDF first to ask questions...'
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
            disabled={!input.trim()}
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
