import React, { useEffect, useRef, useState } from 'react'
import { type PDFDocumentProxy, TextLayer } from 'pdfjs-dist'

interface PdfPageProps {
  document: PDFDocumentProxy
  number: number
  width: number
  height: number
  /** Drawn also when it is out of sight. */
  isKept: boolean
  onDrawn?: ((layer: TextLayer) => void) | undefined
}

/** One page of the PDF. It keeps its place, and is only drawn near the visible part: a drawn page takes megabytes. */
export const PdfPage: React.FC<PdfPageProps> = ({ document: pdf, number, width, height, isKept, onDrawn }) => {
  const sheetRef = useRef<HTMLDivElement | null>(null)
  const [isNear, setIsNear] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const isDrawn = isNear || isKept

  useEffect(() => {
    const sheet = sheetRef.current
    if (!sheet) return
    const observer = new IntersectionObserver(([entry]) => setIsNear(entry?.isIntersecting ?? false), { root: sheet.closest('.pdf-scroll'), rootMargin: '100% 0px' })
    observer.observe(sheet)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!isDrawn) {
      sheetRef.current?.replaceChildren()
      return
    }
    let stop = () => {}
    let stopped = false
    const draw = async () => {
      const sheet = await pdf.getPage(number)
      if (stopped) return
      const scale = width / sheet.getViewport({ scale: 1 }).width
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
      onDrawn?.(layer)
    }
    draw().catch((reason: unknown) => {
      if (!stopped) setError(reason instanceof Error ? reason.message : String(reason))
    })
    return () => {
      stopped = true
      stop()
    }
  }, [pdf, number, width, isDrawn, onDrawn])

  return (
    <div className="pdf-sheet" style={{ width, height }}>
      {error && <p role="alert" className="pdf-problem">Page {number} could not be shown: {error}</p>}
      <div ref={sheetRef} style={{ height: '100%' }} />
    </div>
  )
}
