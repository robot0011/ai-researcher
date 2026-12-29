import React from 'react'
import { X } from 'lucide-react'

export type SideTab = 'files' | 'pdf' | 'graph' | 'memory'

const TABS: { id: SideTab; label: string }[] = [
  { id: 'files', label: 'Files' },
  { id: 'pdf', label: 'Paper' },
  { id: 'graph', label: 'Graph' },
  { id: 'memory', label: 'Notes' },
]

interface SidePanelProps {
  tab: SideTab
  /** Only an answer that was given with the graph has one to show. */
  hasGraph: boolean
  onTabChange: (tab: SideTab) => void
  onClose: () => void
  children: React.ReactNode
}

export const SidePanel: React.FC<SidePanelProps> = ({ tab, hasGraph, onTabChange, onClose, children }) => (
  <div className="panel" style={{ height: '100%' }}>
    <div className="panel-header" style={{ padding: '10px 16px' }}>
      <div role="group" aria-label="Side panel" style={{ display: 'flex', gap: '6px' }}>
        {TABS.filter(({ id }) => id !== 'graph' || hasGraph).map(({ id, label }) => (
          <button
            key={id}
            type="button"
            onClick={() => onTabChange(id)}
            aria-pressed={tab === id}
            className={`pill ${tab === id ? 'pill-indigo' : ''}`}
            style={{ cursor: 'pointer' }}
          >
            {label}
          </button>
        ))}
      </div>
      <button type="button" onClick={onClose} className="btn-ghost" style={{ padding: '4px 6px' }} aria-label="Close side panel">
        <X style={{ width: 15, height: 15 }} />
      </button>
    </div>
    {children}
  </div>
)
