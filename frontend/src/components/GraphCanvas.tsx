import React, { useEffect, useMemo, useRef, useState } from 'react'
import { GraphNode, SubgraphData } from '../types.ts'
import { Network, X } from 'lucide-react'

interface GraphCanvasProps {
  data: SubgraphData | undefined
  question: string | null
  /** Also draws the links from a paper to the names it mentions. */
  showMentions?: boolean
}

// A finding links to everything below it, so all lines run downwards.
const LAYERS = [
  { title: 'You', labels: ['Reader'], pill: 'pill-amber' },
  { title: 'Your notes', labels: ['Note'], pill: 'pill-amber' },
  { title: 'Papers', labels: ['Paper'], pill: 'pill-indigo' },
  { title: 'Findings', labels: ['Finding'], pill: 'pill-emerald' },
  // Saved chats can hold the older labels Concept and Dataset.
  { title: 'Methods, datasets & metrics', labels: ['Entity', 'Concept', 'Dataset', 'Metric'], pill: 'pill-cyan' },
  { title: 'Evidence', labels: ['Evidence'], pill: 'pill-rose' },
]

const COLORS: Record<string, string> = {
  Reader: '#fbbf24',
  Note: '#fbbf24',
  Paper: '#818cf8',
  Finding: '#34d399',
  Entity: '#22d3ee',
  method: '#22d3ee',
  model: '#60a5fa',
  task: '#a78bfa',
  dataset: '#fbbf24',
  concept: '#94a3b8',
  Concept: '#22d3ee',
  Dataset: '#fbbf24',
  Metric: '#f59e0b',
  Evidence: '#fb7185',
}

// These join a paper to something that a finding already joins it to.
const SHORTCUTS = ['MENTIONS', 'PROPOSES', 'EVALUATES_ON']

const colorOf = (node: GraphNode | undefined) => COLORS[node?.properties?.kind ?? ''] ?? COLORS[node?.label ?? ''] ?? '#94a3b8'

function getNodeTitle(node: GraphNode): string {
  if (node.label === 'Reader') return 'You'
  if (node.label === 'Metric') {
    const name = node.properties?.name || node.id
    return node.properties?.value ? `${name} = ${node.properties.value}` : name
  }
  if (node.label === 'Evidence') {
    const text = (node.properties?.text || '').trim()
    return text ? `p.${node.properties.page} · ${text.slice(0, 110)}` : node.id
  }
  return (
    node.properties?.title ||
    node.properties?.name ||
    node.properties?.claim ||
    node.properties?.text ||
    node.id
  )
}

const EMPTY: SubgraphData = { nodes: [], edges: [] }

export const GraphCanvas: React.FC<GraphCanvasProps> = ({ data = EMPTY, question, showMentions = false }) => {
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const nodeRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [lines, setLines] = useState<{ id: string; d: string; source: string; target: string }[]>([])

  const edges = useMemo(() => data.edges.filter((e) => showMentions || !SHORTCUTS.includes(e.type)), [data, showMentions])
  const selectedNode = data.nodes.find((n) => n.id === selectedId)
  const isNear = (id: string) =>
    !selectedNode || id === selectedId || edges.some((e) => (e.source === selectedId && e.target === id) || (e.target === selectedId && e.source === id))

  useEffect(() => {
    const body = bodyRef.current
    if (!body) return
    const measure = () => {
      const origin = body.getBoundingClientRect()
      const top = origin.top - body.scrollTop
      setLines(
        edges.flatMap((edge) => {
          const from = nodeRefs.current[edge.source]?.getBoundingClientRect()
          const to = nodeRefs.current[edge.target]?.getBoundingClientRect()
          if (!from || !to) return []
          const [x1, y1] = [from.left - origin.left + from.width / 2, from.bottom - top]
          const [x2, y2] = [to.left - origin.left + to.width / 2, to.top - top]
          const middle = (y1 + y2) / 2
          return { id: `${edge.source}-${edge.type}-${edge.target}`, source: edge.source, target: edge.target, d: `M ${x1} ${y1} C ${x1} ${middle}, ${x2} ${middle}, ${x2} ${y2}` }
        }),
      )
    }
    const frame = requestAnimationFrame(measure)
    const observer = new ResizeObserver(measure)
    observer.observe(body)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [edges])

  return (
    <>
      {question && (
        <p style={{ padding: '10px 16px', borderBottom: '1px solid var(--border-subtle)', fontSize: '0.8125rem', color: 'var(--text-muted)', flexShrink: 0 }} className="line-clamp-2">
          {question}
        </p>
      )}

      <div ref={bodyRef} style={{ position: 'relative', flex: 1, overflowY: 'auto', padding: '14px' }}>
        {data.nodes.length === 0 ? (
          <div className="panel-empty">
            <Network style={{ width: 28, height: 28, opacity: 0.4 }} />
            <p>
              {question
                ? 'Nothing in the graph belongs to this answer. It cites no passage from your papers, or no finding was taken from the passages it cites.'
                : 'Ask a question to see the findings and concepts linked to the passages it cites.'}
            </p>
          </div>
        ) : (
          <div style={{ position: 'relative', display: 'flex', flexDirection: 'column', gap: '22px' }}>
            <svg aria-hidden="true" style={{ position: 'absolute', left: -14, top: -14, width: 1, height: 1, overflow: 'visible', pointerEvents: 'none' }}>
              {lines.map((line) => {
                const active = line.source === selectedId || line.target === selectedId
                const color = colorOf(data.nodes.find((n) => n.id === line.target))
                return <path key={line.id} d={line.d} fill="none" stroke={color} strokeWidth={active ? 1.8 : 1.1} strokeOpacity={active ? 0.8 : selectedNode ? 0.08 : 0.28} />
              })}
            </svg>
            {LAYERS.filter((layer) => data.nodes.some((n) => layer.labels.includes(n.label))).map((layer, index) => {
              const nodes = data.nodes.filter((n) => layer.labels.includes(n.label))
              return (
                <div key={layer.title} style={{ position: 'relative' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '8px' }}>
                    <span className={`pill ${layer.pill}`} style={{ fontSize: '0.66rem', padding: '2px 7px' }}>L{index + 1}</span>
                    <span style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                      {layer.title}
                    </span>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '7px' }}>
                    {nodes.map((node) => (
                      <button
                        key={node.id}
                        ref={(el) => {
                          nodeRefs.current[node.id] = el
                        }}
                        type="button"
                        aria-pressed={node.id === selectedId}
                        onClick={() => setSelectedId(node.id === selectedId ? null : node.id)}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '6px',
                          maxWidth: '100%',
                          padding: '6px 10px',
                          borderRadius: '8px',
                          background: 'var(--bg-surface)',
                          border: `1px solid ${node.id === selectedId ? colorOf(node) : 'var(--border-subtle)'}`,
                          color: 'var(--text-secondary)',
                          fontSize: '0.75rem',
                          textAlign: 'left',
                          cursor: 'pointer',
                          opacity: isNear(node.id) ? 1 : 0.4,
                        }}
                      >
                        <span className="status-dot" style={{ background: colorOf(node) }} />
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{getNodeTitle(node)}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {selectedNode && (
        <div
          style={{
            margin: '0 12px 12px',
            padding: '12px',
            background: 'var(--bg-elevated)',
            border: '1px solid var(--border-active)',
            borderRadius: '10px',
            fontSize: '0.78rem',
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
            <span className="pill pill-cyan">{selectedNode.properties?.kind ?? selectedNode.label}</span>
            <button
              type="button"
              onClick={() => setSelectedId(null)}
              style={{ background: 'none', border: 'none', color: 'var(--text-dim)', cursor: 'pointer' }}
            >
              <X style={{ width: 13, height: 13 }} />
            </button>
          </div>
          <div style={{ fontWeight: 600, color: 'var(--text-main)', fontSize: '0.84375rem', lineHeight: 1.4 }}>
            {getNodeTitle(selectedNode)}
          </div>
          {selectedNode.properties?.description && (
            <div style={{ color: 'var(--text-muted)', marginTop: '4px', lineHeight: 1.45 }}>
              {selectedNode.properties.description}
            </div>
          )}
          {selectedNode.properties?.domain && (
            <div style={{ color: 'var(--accent-amber)', marginTop: '4px' }}>
              Domain: {selectedNode.properties.domain}
            </div>
          )}
          {selectedNode.label === 'Metric' && (
            <div style={{ color: 'var(--accent-amber)', marginTop: '4px' }}>
              Value: {selectedNode.properties?.value || 'n/a'}
            </div>
          )}
          {selectedNode.label === 'Evidence' && (
            <div style={{ color: 'var(--text-muted)', marginTop: '4px', lineHeight: 1.45, maxHeight: '200px', overflowY: 'auto', overflowWrap: 'anywhere' }}>
              {selectedNode.properties?.text}
            </div>
          )}
        </div>
      )}
    </>
  )
}
