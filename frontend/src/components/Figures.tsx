import { useEffect, useRef, useState } from 'react'
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import { Loader2 } from 'lucide-react'
import { type Box, type FigureMention, type TextPart, bodyText, drawnArea, findFigure } from '../figures.ts'
import type { Citation } from '../types.ts'
import { paperFile, usePdf } from '../usePdf.ts'

interface FiguresProps {
  figures: FigureMention[]
  paperTitle: (source: Citation) => string
  onOpenSource: (source: Citation) => void
}

const WIDTH = 1400

async function textOf(page: PDFPageProxy): Promise<TextPart[]> {
  const viewport = page.getViewport({ scale: 1 })
  const { items } = await page.getTextContent()
  return items.flatMap((item) => {
    if (!('str' in item) || Math.abs(item.transform[1]) > 0.01) return [] // Text on its side is never a caption.
    const [x, bottom] = viewport.convertToViewportPoint(item.transform[4], item.transform[5])
    return [{ text: item.str, font: item.fontName, x: x ?? 0, y: (bottom ?? 0) - item.height, width: item.width, height: item.height }]
  })
}

async function draw(page: PDFPageProxy, area: Box): Promise<HTMLCanvasElement> {
  const scale = WIDTH / area.width
  const canvas = document.createElement('canvas')
  canvas.width = WIDTH
  canvas.height = Math.ceil(area.height * scale)
  // With "print", pdf.js does not wait for screen updates, which stop while the page is hidden.
  await page.render({ canvas, intent: 'print', viewport: page.getViewport({ scale, offsetX: -area.x * scale, offsetY: -area.y * scale }) }).promise
  return canvas
}

/** Removes the white border. Returns nothing when the figure is cut off. */
function trim(canvas: HTMLCanvasElement): HTMLCanvasElement | null {
  const drawn = drawnArea(canvas.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height) ?? { data: new Uint8ClampedArray(), width: 0, height: 0 })
  if (!drawn) return null
  const border = 16
  const small = document.createElement('canvas')
  small.width = drawn.width + 2 * border
  small.height = drawn.height + 2 * border
  const pen = small.getContext('2d')
  if (!pen) return null
  pen.fillStyle = '#fff'
  pen.fillRect(0, 0, small.width, small.height)
  pen.drawImage(canvas, drawn.x, drawn.y, drawn.width, drawn.height, border, border, drawn.width, drawn.height)
  return small
}

interface Picture {
  number: number
  /** Null when no caption of this figure is in the PDF. Without an image, its edges are not clear. */
  found: { page: number; image: { address: string; width: number } | null } | null
}

const addressOf = (canvas: HTMLCanvasElement) =>
  new Promise<string>((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(URL.createObjectURL(blob)) : reject(new Error('The figure could not be drawn.')))))

async function cutOut(pdf: PDFDocumentProxy, numbers: number[]): Promise<Picture[]> {
  const pages = await Promise.all(Array.from({ length: pdf.numPages }, (_, i) => pdf.getPage(i + 1)))
  const texts = await Promise.all(pages.map(textOf))
  const body = bodyText(texts)
  return Promise.all(numbers.map(async (number) => {
    for (const [i, page] of pages.entries()) {
      const { width, height } = page.getViewport({ scale: 1 })
      const figure = body && findFigure(texts[i] ?? [], { width, height }, body, number)
      if (!figure) continue
      const part = figure.area && trim(await draw(page, figure.area))
      return { number, found: { page: i + 1, image: part && { address: await addressOf(part), width: part.width } } }
    }
    return { number, found: null }
  }))
}

function FiguresOfPaper({ source, numbers, title, onOpenSource }: { source: Citation; numbers: number[]; title: string; onOpenSource: (source: Citation) => void }) {
  const { pdf, error: openError } = usePdf(paperFile(source.paper_uid ?? ''))
  const [pictures, setPictures] = useState<Picture[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const key = numbers.join(' ')

  useEffect(() => {
    if (!pdf) return
    let stopped = false
    let made: Picture[] = []
    const release = () => made.forEach(({ found }) => found?.image && URL.revokeObjectURL(found.image.address))
    cutOut(pdf, key.split(' ').map(Number)).then(
      (all) => {
        made = all
        if (stopped) release()
        else setPictures(all)
      },
      (reason: unknown) => !stopped && setError(reason instanceof Error ? reason.message : String(reason)),
    )
    return () => {
      stopped = true
      release()
      setPictures(null)
      setError(null)
    }
  }, [pdf, key])

  const problem = openError?.message ?? error
  if (problem) return <p role="alert" className="figure-note">The figures of {title} could not be shown: {problem}</p>
  if (!pictures) return <p className="figure-note"><Loader2 className="spin" style={{ width: 13, height: 13 }} /> Looking for Figure {numbers.join(', ')}...</p>

  return pictures.map(({ number, found }) => {
    if (!found) return <p key={number} className="figure-note">Figure {number} was not found in the PDF of {title}.</p>
    const open = () => onOpenSource({ number: 0, chunk_uid: `figure ${number} ${source.paper_uid}`, paper_uid: source.paper_uid, title: source.title, text: '', page_number: found.page })
    if (!found.image) return <button key={number} type="button" className="figure-link" onClick={open}>Open Figure {number} · {title} · p. {found.page}</button>
    return (
      <figure key={number} className="figure">
        <button type="button" onClick={open} title="Open this page of the paper">
          <img src={found.image.address} alt={`Figure ${number} of ${title}`} style={{ width: Math.min(found.image.width / 2, 700) }} />
        </button>
        <figcaption>Figure {number} · {title} · p. {found.page}</figcaption>
      </figure>
    )
  })
}

/** Pictures of figures, cut out of the PDF. A long chat only draws those that come into view. */
export default function Figures({ figures, paperTitle, onOpenSource }: FiguresProps) {
  const boxRef = useRef<HTMLDivElement | null>(null)
  const [wasSeen, setWasSeen] = useState(false)
  useEffect(() => {
    if (!boxRef.current) return
    const observer = new IntersectionObserver(([entry]) => entry?.isIntersecting && setWasSeen(true), { rootMargin: '300px 0px' })
    observer.observe(boxRef.current)
    return () => observer.disconnect()
  }, [])

  const papers = new Map(figures.map((f) => [f.source.paper_uid, f.source]))
  return (
    <div ref={boxRef} className="figures">
      {wasSeen && [...papers].map(([uid, source]) => (
        <FiguresOfPaper key={uid} source={source} numbers={figures.filter((f) => f.source.paper_uid === uid).map((f) => f.number)} title={paperTitle(source)} onOpenSource={onOpenSource} />
      ))}
    </div>
  )
}
