import React, { createContext, useContext, useState } from 'react'
import { placeOf } from '../citations.ts'
import { Citation } from '../types.ts'

interface CitationSources {
  citations: Citation[]
  paperTitle: (source: Citation) => string
  onOpenSource: (source: Citation) => void
}

export const CitationContext = createContext<CitationSources>({ citations: [], paperTitle: () => '', onOpenSource: () => {} })

const CARD_WIDTH = 320
const PREVIEW_LENGTH = 180

/** A small source number in the answer. Pointing at it, or reaching it with the keyboard, shows where it leads. */
export const CitationMark: React.FC<{ title?: string; children?: React.ReactNode }> = ({ title, children }) => {
  const { citations, paperTitle, onOpenSource } = useContext(CitationContext)
  const [card, setCard] = useState<React.CSSProperties | null>(null)
  const source = citations.find((c) => c.number === Number(title))
  if (!source) return <>[{children}]</>

  const show = (event: React.SyntheticEvent<HTMLElement>) => {
    const mark = event.currentTarget.getBoundingClientRect()
    const left = Math.max(8, Math.min(mark.left, window.innerWidth - CARD_WIDTH - 8))
    const isLow = mark.bottom > window.innerHeight - 200
    setCard({ left, width: CARD_WIDTH, ...(isLow ? { bottom: window.innerHeight - mark.top + 6 } : { top: mark.bottom + 6 }) })
  }
  const hide = () => setCard(null)
  const shared = {
    className: 'cite',
    'aria-label': `Source ${title}: ${paperTitle(source)}, ${placeOf(source)}`,
    onMouseEnter: show,
    onMouseLeave: hide,
    onFocus: show,
    onBlur: hide,
  }
  const preview = source.text.length > PREVIEW_LENGTH ? `${source.text.slice(0, PREVIEW_LENGTH).trimEnd()}…` : source.text

  return (
    <>
      {source.url ? (
        <a {...shared} href={source.url} target="_blank" rel="noreferrer">{children}</a>
      ) : (
        <button {...shared} type="button" onClick={() => { hide(); onOpenSource(source) }}>{children}</button>
      )}
      {card && (
        <span className="cite-card" style={card} aria-hidden="true">
          <strong>{paperTitle(source)}</strong>
          <span className="cite-place">{placeOf(source)}</span>
          <span>{preview}</span>
        </span>
      )}
    </>
  )
}
