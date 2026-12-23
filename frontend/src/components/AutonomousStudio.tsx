import React, { useState } from 'react'
import {
  Sparkles,
  Search,
  Download,
  FileCode,
  Copy,
  CheckSquare,
  Square,
  ExternalLink,
  ChevronDown,
  ChevronUp,
  ArrowRight,
  BookOpen,
  RotateCcw,
} from 'lucide-react'

interface AutonomousStudioProps {
  activeLibraryUid: string
  onPaperDiscovered?: () => void
}

interface DiscoveredCandidate {
  arxiv_id: string
  title: string
  authors: string[]
  summary: string
  published: string
  pdf_url: string
}

interface ResearchStatus {
  run_id: string
  topic: string
  status: string
  progress: number
  logs: string[]
  discovered_papers: DiscoveredCandidate[]
  latex_draft?: {
    title: string
    abstract: string
    sections: { heading: string; content: string }[]
    full_latex: string
    bibtex: string
  }
}

export const AutonomousStudio: React.FC<AutonomousStudioProps> = ({ activeLibraryUid, onPaperDiscovered }) => {
  const [topic, setTopic] = useState('')
  const [limit, setLimit] = useState(12)
  const [isDiscovering, setIsDiscovering] = useState(false)
  const [candidates, setCandidates] = useState<DiscoveredCandidate[]>([])
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [expandedAbstracts, setExpandedAbstracts] = useState<Set<string>>(new Set())

  const [activeRunId, setActiveRunId] = useState<string | null>(null)
  const [researchData, setResearchData] = useState<ResearchStatus | null>(null)
  const [isIngesting, setIsIngesting] = useState(false)
  const [activeTab, setActiveTab] = useState<'preview' | 'latex' | 'bibtex' | 'logs'>('preview')
  const [copied, setCopied] = useState(false)

  const currentStep = researchData ? 3 : candidates.length > 0 ? 2 : 1

  const handleDiscover = async () => {
    if (!topic.trim()) return
    setIsDiscovering(true)
    setCandidates([])
    setSelectedIds(new Set())
    setResearchData(null)
    setActiveRunId(null)

    try {
      const res = await fetch('/api/research/discover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ topic, limit }),
      })
      const data = await res.json()
      const found: DiscoveredCandidate[] = data.papers || []
      setCandidates(found)
      setSelectedIds(new Set(found.slice(0, 4).map((p) => p.arxiv_id)))
    } catch (e) {
      console.error(e)
    } finally {
      setIsDiscovering(false)
    }
  }

  const toggleSelect = (arxivId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(arxivId)) next.delete(arxivId)
      else next.add(arxivId)
      return next
    })
  }

  const toggleSelectAll = () => {
    if (selectedIds.size === candidates.length) {
      setSelectedIds(new Set())
    } else {
      setSelectedIds(new Set(candidates.map((c) => c.arxiv_id)))
    }
  }

  const toggleAbstract = (arxivId: string) => {
    setExpandedAbstracts((prev) => {
      const next = new Set(prev)
      if (next.has(arxivId)) next.delete(arxivId)
      else next.add(arxivId)
      return next
    })
  }

  const pollStatus = (runId: string) => {
    const interval = setInterval(async () => {
      try {
        const res = await fetch(`/api/research/status/${runId}`)
        if (res.ok) {
          const data: ResearchStatus = await res.json()
          setResearchData(data)
          if (data.status === 'completed' || data.status === 'failed') {
            clearInterval(interval)
            if (onPaperDiscovered) onPaperDiscovered()
          }
        }
      } catch {
        clearInterval(interval)
      }
    }, 2000)
  }

  const handleStartIngestAndDraft = async () => {
    const selectedPapers = candidates.filter((c) => selectedIds.has(c.arxiv_id))
    if (selectedPapers.length === 0) return

    setIsIngesting(true)
    try {
      const res = await fetch('/api/research/ingest-and-draft', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ topic, selected_papers: selectedPapers, library_uid: activeLibraryUid }),
      })
      const data = await res.json()
      setActiveRunId(data.run_id)
      setResearchData(data)
      pollStatus(data.run_id)
    } catch (e) {
      console.error(e)
    } finally {
      setIsIngesting(false)
    }
  }

  const handleReset = () => {
    setCandidates([])
    setSelectedIds(new Set())
    setResearchData(null)
    setActiveRunId(null)
  }

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  const cleanLatexText = (text: string) => {
    if (!text) return ''
    return text
      .replace(/\\textbf\{([^}]+)\}/g, '$1')
      .replace(/\\textit\{([^}]+)\}/g, '$1')
      .replace(/\\cite\{([^}]+)\}/g, '[$1]')
      .replace(/\\section\{([^}]+)\}/g, '$1')
      .replace(/\\subsection\{([^}]+)\}/g, '$1')
      .replace(/\\begin\{equation\}/g, '\n[Equation: ')
      .replace(/\\end\{equation\}/g, ']\n')
  }

  const parseBibtexEntries = (bibtex: string) => {
    if (!bibtex) return []
    const entries: { key: string; title: string; author: string; year: string }[] = []
    const blocks = bibtex.split('@article{').filter(Boolean)
    for (const b of blocks) {
      const key = b.split(',')[0]?.trim() || ''
      const titleMatch = b.match(/title\s*=\s*\{+([^}]+)\}+/)
      const authorMatch = b.match(/author\s*=\s*\{+([^}]+)\}+/)
      const yearMatch = b.match(/year\s*=\s*\{+([^}]+)\}+/)
      if (key) {
        entries.push({
          key,
          title: titleMatch ? titleMatch[1] : 'Research Article',
          author: authorMatch ? authorMatch[1] : 'Authors',
          year: yearMatch ? yearMatch[1] : '2026',
        })
      }
    }
    return entries
  }

  return (
    <div className="panel" style={{ height: '100%' }}>
      <div
        style={{
          padding: '14px 16px',
          borderBottom: '1px solid var(--border-subtle)',
          display: 'flex',
          flexDirection: 'column',
          gap: '12px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Sparkles style={{ width: 16, height: 16, color: 'var(--accent-amber)' }} />
            <h2 style={{ fontSize: '0.875rem', fontWeight: 700, color: 'var(--text-main)' }}>
              ArXiv Discovery & Paper Studio
            </h2>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.72rem' }}>
            {[
              { step: 1, label: '1. Search' },
              { step: 2, label: '2. Select' },
              { step: 3, label: '3. Draft' },
            ].map((s) => (
              <span
                key={s.step}
                className={`pill ${currentStep === s.step ? 'pill-indigo' : currentStep > s.step ? 'pill-emerald' : ''}`}
              >
                {s.label}
              </span>
            ))}
            {(candidates.length > 0 || researchData) && (
              <button
                type="button"
                onClick={handleReset}
                className="btn-ghost"
                style={{ padding: '4px 8px', fontSize: '0.72rem' }}
                title="Start new search"
              >
                <RotateCcw style={{ width: 12, height: 12 }} />
              </button>
            )}
          </div>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault()
            handleDiscover()
          }}
          style={{ display: 'flex', gap: '8px' }}
        >
          <input
            type="text"
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            placeholder="Enter a research topic (e.g. GraphRAG for scientific synthesis)..."
            className="input-field"
            style={{ flex: 1 }}
          />
          <select
            value={limit}
            onChange={(e) => setLimit(Number(e.target.value))}
            className="input-field"
            style={{ width: '130px', background: 'var(--bg-surface)' }}
          >
            <option value={8}>8 papers</option>
            <option value={12}>12 papers</option>
            <option value={16}>16 papers</option>
          </select>
          <button
            type="submit"
            disabled={!topic.trim() || isDiscovering || isIngesting}
            className="btn-primary"
          >
            <Search style={{ width: 14, height: 14 }} />
            <span>{isDiscovering ? 'Searching...' : 'Search ArXiv'}</span>
          </button>
        </form>
      </div>

      {candidates.length > 0 && !researchData && (
        <div
          style={{
            padding: '10px 16px',
            background: 'rgba(99, 102, 241, 0.08)',
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <span style={{ fontSize: '0.8125rem', fontWeight: 600, color: 'var(--text-main)' }}>
              {selectedIds.size} of {candidates.length} papers selected
            </span>
            <button
              type="button"
              onClick={toggleSelectAll}
              className="btn-secondary"
              style={{ fontSize: '0.72rem', padding: '4px 10px' }}
            >
              {selectedIds.size === candidates.length ? 'Deselect All' : 'Select All'}
            </button>
          </div>

          <button
            type="button"
            onClick={handleStartIngestAndDraft}
            disabled={selectedIds.size === 0 || isIngesting}
            className="btn-primary"
          >
            <span>Ingest ({selectedIds.size}) & Draft LaTeX</span>
            <ArrowRight style={{ width: 14, height: 14 }} />
          </button>
        </div>
      )}

      {researchData && (
        <div
          style={{
            padding: '10px 16px',
            background: 'rgba(0, 0, 0, 0.2)',
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: '0.75rem',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span className={`pill ${researchData.status === 'completed' ? 'pill-emerald' : 'pill-amber'}`}>
              {researchData.status}
            </span>
            <span style={{ color: 'var(--text-muted)' }}>{researchData.progress}%</span>
          </div>

          <div style={{ display: 'flex', gap: '4px' }}>
            {(['preview', 'latex', 'bibtex', 'logs'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setActiveTab(tab)}
                className={`btn-ghost ${activeTab === tab ? 'active' : ''}`}
                style={{ padding: '4px 10px', fontSize: '0.75rem', textTransform: 'capitalize' }}
              >
                {tab === 'logs' ? `Logs (${researchData.logs.length})` : tab}
              </button>
            ))}
          </div>
        </div>
      )}

      <div style={{ flex: 1, overflowY: 'auto', padding: '16px' }}>
        {!candidates.length && !researchData && (
          <div
            style={{
              height: '100%',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              textAlign: 'center',
              color: 'var(--text-muted)',
              padding: '24px',
            }}
          >
            <FileCode style={{ width: 38, height: 38, opacity: 0.3, marginBottom: '12px' }} />
            <h3 style={{ fontSize: '0.95rem', fontWeight: 700, color: 'var(--text-main)', marginBottom: '6px' }}>
              Automated Literature Review & LaTeX Drafting
            </h3>
            <p style={{ fontSize: '0.8125rem', maxWidth: '420px', color: 'var(--text-dim)', lineHeight: 1.6 }}>
              Search a topic on ArXiv, pick the papers you want to include, and let the agent index them into your Knowledge Graph and draft a structured paper.
            </p>
          </div>
        )}

        {candidates.length > 0 && !researchData && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {candidates.map((paper) => {
              const isSelected = selectedIds.has(paper.arxiv_id)
              const isExpanded = expandedAbstracts.has(paper.arxiv_id)
              return (
                <div
                  key={paper.arxiv_id}
                  style={{
                    padding: '12px 14px',
                    borderRadius: '10px',
                    background: isSelected ? 'rgba(99, 102, 241, 0.1)' : 'var(--bg-surface)',
                    border: isSelected ? '1px solid var(--border-active)' : '1px solid var(--border-subtle)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px' }}>
                    <button
                      type="button"
                      onClick={() => toggleSelect(paper.arxiv_id)}
                      style={{
                        background: 'none',
                        border: 'none',
                        cursor: 'pointer',
                        padding: 0,
                        marginTop: '2px',
                        color: isSelected ? '#818cf8' : 'var(--text-dim)',
                      }}
                    >
                      {isSelected ? <CheckSquare style={{ width: 17, height: 17 }} /> : <Square style={{ width: 17, height: 17 }} />}
                    </button>

                    <div style={{ flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '8px' }}>
                        <h4 style={{ fontSize: '0.84375rem', fontWeight: 600, color: 'var(--text-main)', lineHeight: 1.4 }}>
                          {paper.title}
                        </h4>
                        <a
                          href={`https://arxiv.org/abs/${paper.arxiv_id}`}
                          target="_blank"
                          rel="noreferrer"
                          className="pill pill-cyan"
                          style={{ textDecoration: 'none', flexShrink: 0 }}
                        >
                          <span>{paper.arxiv_id}</span>
                          <ExternalLink style={{ width: 10, height: 10 }} />
                        </a>
                      </div>

                      <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', marginTop: '4px' }}>
                        {paper.authors.slice(0, 3).join(', ')}{paper.authors.length > 3 ? ' et al.' : ''} · {paper.published}
                      </div>

                      <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', lineHeight: 1.5, marginTop: '6px' }}>
                        {isExpanded ? paper.summary : `${paper.summary.slice(0, 170)}...`}
                      </p>
                      <button
                        type="button"
                        onClick={() => toggleAbstract(paper.arxiv_id)}
                        style={{
                          background: 'none',
                          border: 'none',
                          color: '#a5b4fc',
                          fontSize: '0.72rem',
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '2px',
                          marginTop: '4px',
                        }}
                      >
                        <span>{isExpanded ? 'Show less' : 'Read abstract'}</span>
                        {isExpanded ? <ChevronUp style={{ width: 12, height: 12 }} /> : <ChevronDown style={{ width: 12, height: 12 }} />}
                      </button>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}

        {researchData && (
          <div>
            {activeTab === 'preview' && (
              <div>
                {researchData.latex_draft ? (
                  <div
                    style={{
                      maxWidth: '780px',
                      margin: '0 auto',
                      background: 'var(--bg-surface)',
                      border: '1px solid var(--border-color)',
                      borderRadius: '12px',
                      padding: '28px',
                    }}
                  >
                    <div style={{ marginBottom: '22px', borderBottom: '1px solid var(--border-subtle)', paddingBottom: '18px' }}>
                      <span className="pill pill-indigo" style={{ marginBottom: '10px' }}>
                        Generated Draft
                      </span>
                      <h1 style={{ fontSize: '1.35rem', fontWeight: 800, color: '#f8fafc', lineHeight: 1.3 }}>
                        {researchData.latex_draft.title}
                      </h1>
                    </div>

                    <div
                      style={{
                        background: 'rgba(99, 102, 241, 0.08)',
                        border: '1px solid rgba(99, 102, 241, 0.2)',
                        borderRadius: '10px',
                        padding: '14px 16px',
                        marginBottom: '22px',
                      }}
                    >
                      <div style={{ fontSize: '0.72rem', fontWeight: 700, color: '#a5b4fc', textTransform: 'uppercase', marginBottom: '4px' }}>
                        Abstract
                      </div>
                      <p style={{ fontSize: '0.84375rem', color: 'var(--text-secondary)', lineHeight: 1.65 }}>
                        {researchData.latex_draft.abstract}
                      </p>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
                      {researchData.latex_draft.sections.map((sec, idx) => (
                        <div key={`${sec.heading}-${idx}`} style={{ borderBottom: '1px solid var(--border-subtle)', paddingBottom: '16px' }}>
                          <h2 style={{ fontSize: '1rem', fontWeight: 700, color: '#f8fafc', marginBottom: '8px' }}>
                            {idx + 1}. {sec.heading}
                          </h2>
                          <div style={{ fontSize: '0.84375rem', color: 'var(--text-secondary)', lineHeight: 1.68, whiteSpace: 'pre-wrap' }}>
                            {cleanLatexText(sec.content)}
                          </div>
                        </div>
                      ))}
                    </div>

                    {researchData.latex_draft.bibtex && (
                      <div style={{ marginTop: '22px' }}>
                        <h2 style={{ fontSize: '0.95rem', fontWeight: 700, color: '#f8fafc', marginBottom: '10px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <BookOpen style={{ width: 15, height: 15, color: 'var(--accent-emerald)' }} />
                          <span>References</span>
                        </h2>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                          {parseBibtexEntries(researchData.latex_draft.bibtex).map((entry, bIdx) => (
                            <div key={entry.key} style={{ padding: '8px 10px', background: 'rgba(255, 255, 255, 0.02)', borderRadius: '6px' }}>
                              <strong style={{ color: '#a5b4fc', marginRight: '6px' }}>[{bIdx + 1}]</strong>
                              {entry.author}, "{entry.title}" ({entry.year})
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    <div style={{ display: 'flex', gap: '8px', marginTop: '22px', paddingTop: '14px', borderTop: '1px solid var(--border-subtle)' }}>
                      <a href={`/api/research/download/${activeRunId}/tex`} download className="btn-primary">
                        <Download style={{ width: 14, height: 14 }} />
                        <span>Download .tex</span>
                      </a>
                      <a href={`/api/research/download/${activeRunId}/bib`} download className="btn-secondary">
                        <Download style={{ width: 14, height: 14 }} />
                        <span>Download .bib</span>
                      </a>
                    </div>
                  </div>
                ) : (
                  <div style={{ textAlign: 'center', padding: '48px', color: 'var(--text-muted)' }}>
                    <p style={{ fontWeight: 600, color: 'var(--text-main)' }}>{researchData.status === 'failed' ? 'Drafting failed.' : 'Synthesizing paper draft...'}</p>
                    <p style={{ fontSize: '0.75rem', marginTop: '4px' }}>{researchData.status === 'failed' ? 'Open the Logs tab to see why.' : 'Switch to the Logs tab to view live progress.'}</p>
                  </div>
                )}
              </div>
            )}

            {activeTab === 'latex' && (
              <div style={{ position: 'relative' }}>
                <button
                  type="button"
                  onClick={() => copyToClipboard(researchData.latex_draft?.full_latex || '')}
                  className="btn-secondary"
                  style={{ position: 'absolute', top: 10, right: 10, padding: '4px 10px', fontSize: '0.72rem' }}
                >
                  <Copy style={{ width: 12, height: 12 }} />
                  <span>{copied ? 'Copied' : 'Copy'}</span>
                </button>
                <pre style={{ background: '#080b10', padding: '14px', borderRadius: '10px', border: '1px solid var(--border-subtle)', color: '#7dd3fc', fontSize: '0.75rem', fontFamily: 'var(--font-mono)', overflowX: 'auto', lineHeight: 1.55 }}>
                  {researchData.latex_draft?.full_latex || (researchData.status === 'failed' ? 'Drafting failed. See Logs.' : 'Generating LaTeX...')}
                </pre>
              </div>
            )}

            {activeTab === 'bibtex' && (
              <div style={{ position: 'relative' }}>
                <button
                  type="button"
                  onClick={() => copyToClipboard(researchData.latex_draft?.bibtex || '')}
                  className="btn-secondary"
                  style={{ position: 'absolute', top: 10, right: 10, padding: '4px 10px', fontSize: '0.72rem' }}
                >
                  <Copy style={{ width: 12, height: 12 }} />
                  <span>{copied ? 'Copied' : 'Copy'}</span>
                </button>
                <pre style={{ background: '#080b10', padding: '14px', borderRadius: '10px', border: '1px solid var(--border-subtle)', color: '#6ee7b7', fontSize: '0.75rem', fontFamily: 'var(--font-mono)', overflowX: 'auto', lineHeight: 1.55 }}>
                  {researchData.latex_draft?.bibtex || (researchData.status === 'failed' ? 'Drafting failed. See Logs.' : 'Generating BibTeX...')}
                </pre>
              </div>
            )}

            {activeTab === 'logs' && (
              <div style={{ background: '#080b10', padding: '14px', borderRadius: '10px', border: '1px solid var(--border-subtle)', fontFamily: 'var(--font-mono)', fontSize: '0.75rem', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                {researchData.logs.map((log, idx) => (
                  <div key={`${log.slice(0, 15)}-${idx}`} style={{ color: log.includes('Error') ? '#fda4af' : log.includes('Completed') ? '#6ee7b7' : '#94a3b8' }}>
                    <span style={{ color: 'var(--text-dim)', marginRight: '8px' }}>[{idx + 1}]</span>
                    {log}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
