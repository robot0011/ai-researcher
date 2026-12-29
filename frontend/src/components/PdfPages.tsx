import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { PDFDocumentProxy, TextLayer } from 'pdfjs-dist'
import { Loader2, ZoomIn, ZoomOut } from 'lucide-react'
import { findPassage } from '../highlight.ts'
import { PdfPage } from './PdfPage.tsx'

interface PdfPagesProps {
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

/** All pages below each other. Opens at the passage. */
export const PdfPages: React.FC<PdfPagesProps> = ({ document: pdf, passage, passagePage, onMissing }) => {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const firstMark = useRef<HTMLElement | undefined>(undefined)
  const wasShown = useRef(false)
  const [page, setPage] = useState(passagePage)
  const [zoom, setZoom] = useState(0)
  const [width, setWidth] = useState(0)
  /** Height divided by width of every page, so each has its place before it is drawn. */
  const [shapes, setShapes] = useState<{ number: number; ratio: number }[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const pageWidth = width * (ZOOMS[zoom] ?? 1)
  const isReady = shapes !== null && width > 0

  useEffect(() => {
    const scroller = scrollRef.current
    if (!scroller) return
    const observer = new ResizeObserver(() => setWidth(scroller.clientWidth))
    observer.observe(scroller)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    let stopped = false
    Promise.all(Array.from({ length: pdf.numPages }, async (_, i) => {
      const { width: w, height: h } = (await pdf.getPage(i + 1)).getViewport({ scale: 1 })
      return { number: i + 1, ratio: h / w }
    })).then(
      (all) => !stopped && setShapes(all),
      (reason: unknown) => !stopped && setError(reason instanceof Error ? reason.message : String(reason)),
    )
    return () => {
      stopped = true
    }
  }, [pdf])

  const showSource = useCallback(() => {
    const scroller = scrollRef.current
    const target = firstMark.current ?? scroller?.children[passagePage - 1]
    if (scroller && target) scroller.scrollTop += target.getBoundingClientRect().top - scroller.getBoundingClientRect().top - (firstMark.current ? 90 : 0)
  }, [passagePage])

  // Another width or zoom keeps the part that was in view.
  const lastWidth = useRef(0)
  useLayoutEffect(() => {
    const scroller = scrollRef.current
    if (!scroller || !isReady) return
    if (lastWidth.current === 0) showSource()
    else scroller.scrollTop *= pageWidth / lastWidth.current
    lastWidth.current = pageWidth
  }, [isReady, pageWidth, showSource])

  const onPassageDrawn = useCallback((layer: TextLayer) => {
    if (!passage) return
    firstMark.current = mark(layer, passage)
    if (!firstMark.current) onMissing()
    if (!wasShown.current) showSource()
    wasShown.current = true
  }, [passage, onMissing, showSource])

  const trackPage = () => {
    const scroller = scrollRef.current
    if (!scroller) return
    const middle = scroller.getBoundingClientRect().top + scroller.clientHeight / 2
    const passed = [...scroller.children].filter((sheet) => sheet.getBoundingClientRect().top <= middle).length
    setPage(Math.max(1, passed))
  }

  return (
    <>
      <div className="pdf-tools">
        <span>{page} / {pdf.numPages}</span>
        {passage && page !== passagePage && (
          <button type="button" className="pill pill-amber" style={{ cursor: 'pointer' }} onClick={showSource}>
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
      {error && <p role="alert" className="pdf-problem">This PDF could not be shown: {error}</p>}
      {!isReady && !error && <div className="panel-empty"><Loader2 className="spin" style={{ width: 20, height: 20 }} /></div>}
      <div ref={scrollRef} className="pdf-scroll" tabIndex={0} role="region" aria-label="Pages of the paper" onScroll={trackPage}>
        {isReady && shapes.map(({ number, ratio }) => (
          <PdfPage
            key={number}
            document={pdf}
            number={number}
            width={pageWidth}
            height={pageWidth * ratio}
            isKept={number === passagePage}
            onDrawn={number === passagePage ? onPassageDrawn : undefined}
          />
        ))}
      </div>
    </>
  )
}
