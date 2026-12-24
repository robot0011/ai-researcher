import { useCallback, useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { type PDFDocumentProxy, GlobalWorkerOptions, getDocument } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { ExternalLink, Loader2 } from 'lucide-react'
import { Citation } from '../types.ts'
import { PdfPage } from './PdfPage.tsx'

GlobalWorkerOptions.workerSrc = workerUrl

interface PdfViewerProps {
  source: Citation
  title: string | undefined
}

export default function PdfViewer({ source, title }: PdfViewerProps) {
  const address = `/api/papers/${encodeURIComponent(source.paper_uid ?? '')}/file`
  const { data: bytes, error: downloadError } = useQuery<ArrayBuffer>({
    queryKey: ['pdf', address],
    staleTime: Infinity,
    retry: false,
    queryFn: async () => {
      const res = await fetch(address)
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.detail ?? `The server answered with status ${res.status}.`)
      return res.arrayBuffer()
    },
  })

  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null)
  const [openError, setOpenError] = useState<Error | null>(null)
  useEffect(() => {
    if (!bytes) return
    let closed = false
    const task = getDocument({
      data: new Uint8Array(bytes.slice(0)), // pdf.js takes ownership of the buffer.
      cMapUrl: '/pdfjs/cmaps/',
      standardFontDataUrl: '/pdfjs/standard_fonts/',
      wasmUrl: '/pdfjs/wasm/',
      iccUrl: '/pdfjs/iccs/',
    })
    task.promise.then(
      (opened) => !closed && setPdf(opened),
      (reason: unknown) => !closed && setOpenError(reason instanceof Error ? reason : new Error(String(reason))),
    )
    return () => {
      closed = true
      setPdf(null)
      setOpenError(null)
      void task.destroy()
    }
  }, [bytes])

  const [missing, setMissing] = useState<string | null>(null)
  const onMissing = useCallback(() => setMissing(source.chunk_uid), [source.chunk_uid])
  const isMissing = missing === source.chunk_uid
  const page = source.page_number ?? 1
  const error = downloadError ?? openError

  return (
    <>
      <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border-subtle)', flexShrink: 0 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: '10px' }}>
          <span style={{ flex: 1, minWidth: 0, fontSize: '0.875rem', fontWeight: 600 }} className="line-clamp-2">
            [{source.number}] {title ?? 'Paper'}
          </span>
          <a href={`${address}#page=${page}`} target="_blank" rel="noreferrer" className="source-link">
            Page {page} <ExternalLink style={{ width: 12, height: 12 }} />
          </a>
        </div>
        {source.section && <p style={{ marginTop: '4px', fontSize: '0.8125rem', color: 'var(--text-secondary)' }}>{source.section}</p>}
        {isMissing && (
          <p role="status" style={{ marginTop: '6px', fontSize: '0.8125rem', color: '#fbbf24' }}>
            The passage could not be marked on this page. This is the text the AI read:
          </p>
        )}
        <details key={`${source.chunk_uid} ${isMissing}`} open={isMissing} style={{ marginTop: '6px' }}>
          <summary style={{ cursor: 'pointer', fontSize: '0.8125rem', color: 'var(--text-muted)' }}>Passage the AI read</summary>
          <p style={{ marginTop: '6px', maxHeight: '180px', overflowY: 'auto', fontSize: '0.875rem', lineHeight: 1.6, color: 'var(--text-secondary)', overflowWrap: 'anywhere' }}>
            {source.text}
          </p>
        </details>
      </div>
      {error ? (
        <div className="panel-empty" role="alert">
          <p>{error.message}</p>
        </div>
      ) : pdf ? (
        <PdfPage key={source.chunk_uid} document={pdf} passage={source.text} passagePage={page} onMissing={onMissing} />
      ) : (
        <div className="panel-empty">
          <Loader2 className="spin" style={{ width: 20, height: 20 }} />
        </div>
      )}
    </>
  )
}
