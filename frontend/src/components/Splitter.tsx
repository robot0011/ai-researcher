import React from 'react'

interface SplitterProps {
  label: string
  value: number
  min: number
  max: number
  /** How far an arrow key moves it to the right. Negative if the value shrinks that way. */
  step: number
  /** The value for a place of the pointer, counted from the left edge of the columns. */
  valueAt: (x: number, width: number) => number
  onChange: (value: number) => void
  onReset: () => void
}

/** The space between two columns. Drag it, or use the arrow keys, to change their width. */
export const Splitter: React.FC<SplitterProps> = ({ label, value, min, max, step, valueAt, onChange, onReset }) => {
  const change = (next: number) => onChange(Math.min(max, Math.max(min, next)))
  return (
    <div
      className="splitter"
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(((value - min) / (max - min)) * 100)}
      tabIndex={0}
      title="Drag to change the width. Double-click for the normal width."
      onDoubleClick={onReset}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
        event.preventDefault()
        change(value + (event.key === 'ArrowRight' ? step : -step))
      }}
      onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)}
      onPointerMove={(event) => {
        const columns = event.currentTarget.parentElement?.getBoundingClientRect()
        if (columns && event.currentTarget.hasPointerCapture(event.pointerId)) change(valueAt(event.clientX - columns.left, columns.width))
      }}
    />
  )
}
