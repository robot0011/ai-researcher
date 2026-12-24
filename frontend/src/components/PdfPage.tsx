import React, { useEffect, useRef, useState } from 'react'
import { type PDFDocumentProxy, TextLayer } from 'pdfjs-dist'
import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut } from 'lucide-react'
import { findPassage } from '../highlight.ts'

interface PdfPageProps {
  document: PDFDocumentProxy
  passage: string
  passagePage: number
  onMissing: () => void
}

const ZOOMS = [1, 1.25, 1.5, 2, 3]

/** Marks the passage in the invisible text over the page, and returns the first mark. */
function mark(layer: TextLayer, passage: string): HTMLElement | undefined {
  const marks = findPassage(layer.textContentItemsStr, passage).flatMap(({ index, start, end }) => {
    const part = layer.textDivs[index]
    const text = layer.textContentItemsStr[index]
    if (!part || text === undefined) return []
    const found = document.createElement('mark')
    found.textContent = text.slice(start, end)
    part.replaceChildren(text.slice(0, start), found, text.slice(end))
    return found
  })
  return marks[0]
}

export const PdfPage: React.FC<PdfPageProps> = ({ document: pdf, passage, passagePage, onMissing }) => {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const sheetRef = useRef<HTMLDivElement | null>(null)
  const [page, setPage] = useState(passagePage)
  const [zoom, setZoom] = useState(0)
  const [width, setWidth] = useState(0)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const scroller = scrollRef.current
    if (!scroller) return
    const observer = new ResizeObserver(() => setWidth(scroller.clientWidth))
    observer.observe(scroller)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (width === 0) return
    let stop = () => {}
    let stopped = false
    const draw = async () => {
      const sheet = await pdf.getPage(page)
      if (stopped) return
      const scale = (width / sheet.getViewport({ scale: 1 }).width) * (ZOOMS[zoom] ?? 1)
      const viewport = sheet.getViewport({ scale })

      const canvas = document.createElement('canvas')
      const density = window.devicePixelRatio || 1
      canvas.width = Math.floor(viewport.width * density)
      canvas.height = Math.floor(viewport.height * density)
      canvas.style.width = `${viewport.width}px`
      canvas.style.height = `${viewport.height}px`
      const drawing = sheet.render({ canvas, viewport, transform: [density, 0, 0, density, 0, 0] })

      const text = document.createElement('div')
      text.className = 'pdf-text'
      text.style.setProperty('--total-scale-factor', String(scale))
      const layer = new TextLayer({ textContentSource: sheet.streamTextContent(), container: text, viewport })
      stop = () => {
        drawing.cancel()
        layer.cancel()
      }
      await Promise.all([drawing.promise, layer.render()])
      if (stopped) return

      sheetRef.current?.replaceChildren(canvas, text)
      setError(null)
      const first = page === passagePage ? mark(layer, passage) : undefined
      const scroller = scrollRef.current
      if (scroller) scroller.scrollTop = first ? first.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 90 : 0
      if (page === passagePage && !first) onMissing()
    }
    draw().catch((reason: unknown) => {
      if (!stopped) setError(reason instanceof Error ? reason.message : String(reason))
    })
    return () => {
      stopped = true
      stop()
    }
  }, [pdf, page, zoom, width, passage, passagePage, onMissing])

  return (
    <>
      <div className="pdf-tools">
        <button type="button" className="btn-ghost" aria-label="Previous page" disabled={page <= 1} onClick={() => setPage(page - 1)}>
          <ChevronLeft style={{ width: 16, height: 16 }} />
        </button>
        <span>{page} / {pdf.numPages}</span>
        <button type="button" className="btn-ghost" aria-label="Next page" disabled={page >= pdf.numPages} onClick={() => setPage(page + 1)}>
          <ChevronRight style={{ width: 16, height: 16 }} />
        </button>
        {page !== passagePage && (
          <button type="button" className="pill pill-amber" style={{ cursor: 'pointer' }} onClick={() => setPage(passagePage)}>
            Back to the source
          </button>
        )}
        <span style={{ marginLeft: 'auto' }} />
        <button type="button" className="btn-ghost" aria-label="Zoom out" disabled={zoom === 0} onClick={() => setZoom(zoom - 1)}>
          <ZoomOut style={{ width: 16, height: 16 }} />
        </button>
        <button type="button" className="btn-ghost" aria-label="Zoom in" disabled={zoom === ZOOMS.length - 1} onClick={() => setZoom(zoom + 1)}>
          <ZoomIn style={{ width: 16, height: 16 }} />
        </button>
      </div>
      {error && <p role="alert" style={{ padding: '10px 16px', color: 'var(--accent-rose)', fontSize: '0.875rem' }}>This page could not be shown: {error}</p>}
      <div ref={scrollRef} className="pdf-scroll">
        <div ref={sheetRef} className="pdf-sheet" />
      </div>
    </>
  )
}
