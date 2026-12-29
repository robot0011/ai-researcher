import { useCallback, useState } from 'react'
import { ExternalLink, Loader2 } from 'lucide-react'
import { Citation } from '../types.ts'
import { paperFile, usePdf } from '../usePdf.ts'
import { PdfPages } from './PdfPages.tsx'

interface PdfViewerProps {
  /** Without text, the whole paper is opened to read, and nothing is marked. */
  source: Citation
  title: string | undefined
}

export default function PdfViewer({ source, title }: PdfViewerProps) {
  const address = paperFile(source.paper_uid ?? '')
  const { pdf, error } = usePdf(address)

  const [missing, setMissing] = useState<string | null>(null)
  const onMissing = useCallback(() => setMissing(source.chunk_uid), [source.chunk_uid])
  const isMissing = missing === source.chunk_uid
  const page = source.page_number ?? 1

  return (
    <>
      <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border-subtle)', flexShrink: 0 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: '10px' }}>
          <span style={{ flex: 1, minWidth: 0, fontSize: '0.875rem', fontWeight: 600 }} className="line-clamp-2">
            {source.number > 0 && source.text && `[${source.number}] `}{title ?? 'Paper'}
          </span>
          <a href={`${address}#page=${page}`} target="_blank" rel="noreferrer" className="source-link">
            {source.text ? `Page ${page}` : 'New tab'} <ExternalLink style={{ width: 12, height: 12 }} />
          </a>
        </div>
        {source.section && <p style={{ marginTop: '4px', fontSize: '0.8125rem', color: 'var(--text-secondary)' }}>{source.section}</p>}
        {isMissing && (
          <p role="status" style={{ marginTop: '6px', fontSize: '0.8125rem', color: 'var(--accent-amber)' }}>
            The passage could not be marked on this page. This is the text the AI read:
          </p>
        )}
        {source.text && <details key={`${source.chunk_uid} ${isMissing}`} open={isMissing} style={{ marginTop: '6px' }}>
          <summary style={{ cursor: 'pointer', fontSize: '0.8125rem', color: 'var(--text-muted)' }}>Passage the AI read</summary>
          <p style={{ marginTop: '6px', maxHeight: '180px', overflowY: 'auto', fontSize: '0.875rem', lineHeight: 1.6, color: 'var(--text-secondary)', overflowWrap: 'anywhere' }}>
            {source.text}
          </p>
        </details>}
      </div>
      {error ? (
        <div className="panel-empty" role="alert">
          <p>{error.message}</p>
        </div>
      ) : pdf ? (
        <PdfPages key={source.chunk_uid} document={pdf} passage={source.text} passagePage={page} onMissing={onMissing} />
      ) : (
        <div className="panel-empty">
          <Loader2 className="spin" style={{ width: 20, height: 20 }} />
        </div>
      )}
    </>
  )
}
