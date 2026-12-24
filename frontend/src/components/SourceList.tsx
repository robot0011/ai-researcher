import React from 'react'
import { pageOf, sectionName, splitByUse } from '../citations.ts'
import { Citation } from '../types.ts'

interface SourceListProps {
  content: string
  citations: Citation[]
  paperTitle: (source: Citation) => string
  openSource: Citation | null
  onOpenSource: (source: Citation) => void
}

const describe = (source: Citation, title: string) =>
  [
    title,
    source.section,
    source.score !== undefined && `Similarity to the question: ${source.score.toFixed(2)}`,
    source.via && `Found through the graph: ${source.via.join(', ')}`,
  ].filter(Boolean).join('. ')

export const SourceList: React.FC<SourceListProps> = ({ content, citations, paperTitle, openSource, onOpenSource }) => {
  const { cited, unused } = splitByUse(content, citations)

  const row = (source: Citation) => {
    const inside = (
      <>
        <span className="source-number">{source.number}</span>
        <span className="source-title">{paperTitle(source)}</span>
        {source.section && <span className="source-section">{sectionName(source)}</span>}
        <span className="source-page">{source.url ? 'arXiv' : pageOf(source)}</span>
      </>
    )
    return (
      <li key={source.chunk_uid}>
        {source.url ? (
          <a href={source.url} target="_blank" rel="noreferrer" className="pill source-pill" title={paperTitle(source)}>{inside}</a>
        ) : (
          <button
            type="button"
            onClick={() => onOpenSource(source)}
            aria-pressed={openSource === source}
            className={`pill source-pill ${openSource === source ? 'pill-emerald' : ''}`}
            title={describe(source, paperTitle(source))}
          >
            {inside}
          </button>
        )}
      </li>
    )
  }

  return (
    <>
      {cited.length > 0 && <ul className="source-list">{cited.map(row)}</ul>}
      {unused.length > 0 && (
        <details style={{ width: '100%' }}>
          <summary style={{ cursor: 'pointer', fontSize: '0.8125rem', color: 'var(--text-dim)' }}>Read but not cited ({unused.length})</summary>
          <ul className="source-list" style={{ marginTop: '6px' }}>{unused.map(row)}</ul>
        </details>
      )}
    </>
  )
}
