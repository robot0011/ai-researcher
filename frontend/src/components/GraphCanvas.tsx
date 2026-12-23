import React, { useEffect, useMemo, useRef, useState } from 'react'
import { GraphNode, SubgraphData } from '../types.ts'
import { Network, Trash2, X, ChevronRight, Layers } from 'lucide-react'

interface GraphCanvasProps {
  data: SubgraphData
  selectedPaperUid?: string | null
  onNodeSelect?: (node: GraphNode | null) => void
  onRemovePaperFromGraph?: (paperUid: string) => Promise<void>
}

interface ConnectorLine {
  id: string
  d: string
  color: string
  active: boolean
}

const LAYER_META = [
  {
    key: 'Paper',
    tag: 'L1',
    title: 'Papers',
    color: '#818cf8',
    bg: 'rgba(99, 102, 241, 0.14)',
    border: 'rgba(99, 102, 241, 0.45)',
  },
  {
    key: 'FindingDataset',
    tag: 'L2',
    title: 'Findings & Datasets',
    color: '#34d399',
    bg: 'rgba(16, 185, 129, 0.12)',
    border: 'rgba(16, 185, 129, 0.4)',
  },
  {
    key: 'Concept',
    tag: 'L3',
    title: 'Concepts',
    color: '#22d3ee',
    bg: 'rgba(6, 182, 212, 0.12)',
    border: 'rgba(6, 182, 212, 0.4)',
  },
] as const

type NormalizedLabel = 'Paper' | 'Finding' | 'Dataset' | 'Metric' | 'Concept' | 'Evidence' | 'Other'

function normalizeLabel(label: string): NormalizedLabel {
  const clean = label.replace('Node', '')
  if (clean === 'Paper') return 'Paper'
  if (clean === 'Finding') return 'Finding'
  if (clean === 'Dataset') return 'Dataset'
  if (clean === 'Metric') return 'Metric'
  if (clean === 'Concept') return 'Concept'
  if (clean === 'Evidence' || clean === 'Chunk') return 'Evidence'
  return 'Other'
}

function getNodeTitle(node: GraphNode): string {
  const norm = normalizeLabel(node.label)
  if (norm === 'Metric') {
    const name = node.properties?.name || node.id
    return node.properties?.value ? `${name} = ${node.properties.value}` : name
  }
  if (norm === 'Evidence') {
    const text = (node.properties?.text || '').trim()
    return text ? text.slice(0, 110) : node.id
  }
  return (
    node.properties?.title ||
    node.properties?.name ||
    node.properties?.claim ||
    node.id
  )
}

export const GraphCanvas: React.FC<GraphCanvasProps> = ({
  data,
  selectedPaperUid,
  onNodeSelect,
  onRemovePaperFromGraph,
}) => {
  const canvasBodyRef = useRef<HTMLDivElement | null>(null)
  const nodeRefs = useRef<Record<string, HTMLButtonElement | null>>({})

  const [activePaperId, setActivePaperId] = useState<string | null>(null)
  const [selectedNode, setSelectedNode] = useState<GraphNode | null>(null)
  const [isRemovingNode, setIsRemovingNode] = useState(false)
  const [lines, setLines] = useState<ConnectorLine[]>([])

  const papers = useMemo(
    () => (data.nodes || []).filter((n) => normalizeLabel(n.label) === 'Paper'),
    [data.nodes]
  )
  const allL2 = useMemo(
    () =>
      (data.nodes || []).filter((n) => {
        const norm = normalizeLabel(n.label)
        return norm === 'Finding' || norm === 'Dataset' || norm === 'Metric'
      }),
    [data.nodes]
  )
  const allL3 = useMemo(
    () => (data.nodes || []).filter((n) => normalizeLabel(n.label) === 'Concept'),
    [data.nodes]
  )
  const allEvidence = useMemo(
    () => (data.nodes || []).filter((n) => normalizeLabel(n.label) === 'Evidence'),
    [data.nodes]
  )

  useEffect(() => {
    if (selectedPaperUid) {
      setActivePaperId(papers.some((p) => p.id === selectedPaperUid) ? selectedPaperUid : null)
    } else if (papers.length > 0) {
      setActivePaperId((prev) =>
        prev && papers.some((p) => p.id === prev) ? prev : papers[0].id
      )
    } else {
      setActivePaperId(null)
    }
    setSelectedNode(null)
  }, [selectedPaperUid, papers])

  const visiblePapers = useMemo(
    () => papers.filter((p) => p.id === activePaperId),
    [papers, activePaperId]
  )

  const visibleL2 = useMemo(() => {
    const edges = data.edges || []
    if (!activePaperId) return []
    const l2ById = new Map(allL2.map((n) => [n.id, n]))
    const linked = new Set<string>()

    for (const edge of edges) {
      if (edge.source === activePaperId && l2ById.has(edge.target)) linked.add(edge.target)
      if (edge.target === activePaperId && l2ById.has(edge.source)) linked.add(edge.source)
    }

    const activeFindings = new Set<string>()
    for (const node of allL2) {
      if (
        normalizeLabel(node.label) === 'Finding' &&
        node.properties?.paper_uid === activePaperId
      ) {
        linked.add(node.id)
        activeFindings.add(node.id)
      }
    }
    for (const id of linked) {
      if (normalizeLabel(l2ById.get(id)?.label || '') === 'Finding') activeFindings.add(id)
    }

    for (const edge of edges) {
      if (!activeFindings.has(edge.source)) continue
      if (
        (edge.type === 'REPORTS_METRIC' || edge.type === 'TESTED_ON') &&
        l2ById.has(edge.target)
      ) {
        linked.add(edge.target)
      }
    }

    if (selectedNode && l2ById.has(selectedNode.id)) linked.add(selectedNode.id)
    return allL2.filter((n) => linked.has(n.id))
  }, [activePaperId, allL2, data.edges, selectedNode])

  const visibleL3 = useMemo(() => {
    const edges = data.edges || []
    if (!activePaperId || edges.length === 0) return []
    const l3ById = new Map(allL3.map((n) => [n.id, n]))
    const linked = new Set<string>()
    for (const edge of edges) {
      if (edge.source === activePaperId && l3ById.has(edge.target)) linked.add(edge.target)
      if (edge.target === activePaperId && l3ById.has(edge.source)) linked.add(edge.source)
    }
    if (selectedNode && l3ById.has(selectedNode.id)) linked.add(selectedNode.id)
    return allL3.filter((n) => linked.has(n.id))
  }, [activePaperId, allL3, data.edges, selectedNode])

  const visibleEvidence = useMemo(() => {
    if (!selectedNode) return []
    const selectedNorm = normalizeLabel(selectedNode.label)
    const findingIds = new Set<string>()
    const evidenceIds = new Set<string>()
    if (selectedNorm === 'Finding') {
      findingIds.add(selectedNode.id)
    } else if (selectedNorm === 'Metric') {
      for (const edge of data.edges || []) {
        if (edge.type === 'REPORTS_METRIC' && edge.target === selectedNode.id) findingIds.add(edge.source)
      }
    } else if (selectedNorm === 'Evidence') {
      evidenceIds.add(selectedNode.id)
      for (const edge of data.edges || []) {
        if (edge.type === 'EVIDENCED_BY' && edge.target === selectedNode.id) findingIds.add(edge.source)
      }
    } else {
      return []
    }
    for (const edge of data.edges || []) {
      if (edge.type === 'EVIDENCED_BY' && findingIds.has(edge.source)) evidenceIds.add(edge.target)
    }
    return allEvidence.filter((n) => evidenceIds.has(n.id))
  }, [allEvidence, data.edges, selectedNode])

  const visibleIds = useMemo(() => {
    const s = new Set<string>()
    for (const p of visiblePapers) s.add(p.id)
    for (const n of visibleL2) s.add(n.id)
    for (const n of visibleL3) s.add(n.id)
    for (const n of visibleEvidence) s.add(n.id)
    return s
  }, [visiblePapers, visibleL2, visibleL3, visibleEvidence])

  useEffect(() => {
    const computeLines = () => {
      const container = canvasBodyRef.current
      if (!container) return
      const containerRect = container.getBoundingClientRect()
      const nextLines: ConnectorLine[] = []

      const visiblePairs: Array<{ id: string; source: string; target: string; color: string; active: boolean }> = []

      for (const edge of data.edges || []) {
        if (!visibleIds.has(edge.source) || !visibleIds.has(edge.target)) continue
        const involvesActive =
          edge.source === activePaperId ||
          edge.target === activePaperId ||
          edge.source === selectedNode?.id ||
          edge.target === selectedNode?.id
        const enrichmentLink =
          edge.type === 'REPORTS_METRIC' || edge.type === 'TESTED_ON' || edge.type === 'EVIDENCED_BY'
        if (!involvesActive && !enrichmentLink) continue

        const tgtNode = [...visibleL2, ...visibleL3, ...visibleEvidence].find((n) => n.id === edge.target)
        const tgtNorm = tgtNode ? normalizeLabel(tgtNode.label) : 'Concept'
        const color =
          tgtNorm === 'Dataset'
            ? '#fbbf24'
            : tgtNorm === 'Metric'
              ? '#f59e0b'
              : tgtNorm === 'Evidence'
                ? '#fb7185'
                : tgtNorm === 'Finding'
                  ? '#34d399'
                  : '#22d3ee'

        visiblePairs.push({
          id: `${edge.source}->${edge.target}-${edge.type}`,
          source: edge.source,
          target: edge.target,
          color,
          active:
            selectedNode?.id === edge.target ||
            selectedNode?.id === edge.source ||
            activePaperId === edge.source,
        })
      }

      if (visiblePairs.length === 0 && activePaperId && (data.edges || []).length === 0) {
        for (const n of [...visibleL2, ...visibleL3]) {
          const norm = normalizeLabel(n.label)
          visiblePairs.push({
            id: `implicit-${activePaperId}->${n.id}`,
            source: activePaperId,
            target: n.id,
            color:
              norm === 'Dataset'
                ? '#fbbf24'
                : norm === 'Metric'
                  ? '#f59e0b'
                  : norm === 'Finding'
                    ? '#34d399'
                    : '#22d3ee',
            active: selectedNode?.id === n.id || selectedNode?.id === activePaperId,
          })
        }
      }

      for (const pair of visiblePairs) {
        const srcEl = nodeRefs.current[pair.source]
        const tgtEl = nodeRefs.current[pair.target]
        if (!srcEl || !tgtEl) continue

        const sRect = srcEl.getBoundingClientRect()
        const tRect = tgtEl.getBoundingClientRect()

        const x1 = sRect.left - containerRect.left + sRect.width / 2
        const y1 = sRect.bottom - containerRect.top
        const x2 = tRect.left - containerRect.left + tRect.width / 2
        const y2 = tRect.top - containerRect.top

        const midY = (y1 + y2) / 2
        const d = `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`

        nextLines.push({
          id: pair.id,
          d,
          color: pair.color,
          active: pair.active,
        })
      }

      setLines(nextLines)
    }

    const raf = requestAnimationFrame(computeLines)
    const observer = new ResizeObserver(computeLines)
    if (canvasBodyRef.current) observer.observe(canvasBodyRef.current)
    window.addEventListener('resize', computeLines)

    return () => {
      cancelAnimationFrame(raf)
      observer.disconnect()
      window.removeEventListener('resize', computeLines)
    }
  }, [data.edges, visibleIds, visibleL2, visibleL3, visibleEvidence, activePaperId, selectedNode])

  const handleSelectNode = (node: GraphNode) => {
    const norm = normalizeLabel(node.label)
    if (norm === 'Paper') {
      setActivePaperId(node.id)
    }
    const next = selectedNode?.id === node.id ? null : node
    setSelectedNode(next)
    if (onNodeSelect) onNodeSelect(next)
  }

  const totalNodes = data.nodes?.length || 0

  return (
    <div className="panel" style={{ height: '100%' }}>
      <div className="panel-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <Layers style={{ width: 16, height: 16, color: '#818cf8' }} />
          <h3 style={{ fontSize: '0.875rem', fontWeight: 700, color: 'var(--text-main)' }}>
            Layered Graph
          </h3>
        </div>
        <span style={{ fontSize: '0.72rem', color: 'var(--text-dim)', fontWeight: 600 }}>
          {visiblePapers.length} paper{visiblePapers.length === 1 ? '' : 's'} · {visibleL2.length + visibleL3.length + visibleEvidence.length} shown
        </span>
      </div>

      <div
        ref={canvasBodyRef}
        style={{
          position: 'relative',
          flex: 1,
          overflowY: 'auto',
          padding: '14px',
          display: 'flex',
          flexDirection: 'column',
          gap: '22px',
        }}
      >
        {totalNodes === 0 ? (
          <div
            style={{
              height: '100%',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              textAlign: 'center',
              padding: '24px',
              color: 'var(--text-dim)',
              fontSize: '0.8125rem',
            }}
          >
            <Network style={{ width: 28, height: 28, opacity: 0.3, marginBottom: '8px' }} />
            <p style={{ color: 'var(--text-muted)', fontWeight: 500 }}>No graph nodes yet</p>
            <p style={{ fontSize: '0.75rem', marginTop: '4px', maxWidth: '240px' }}>
              Upload a PDF to this library to see its Paper → Findings → Concepts hierarchy.
            </p>
          </div>
        ) : (
          <>
            <svg
              aria-hidden="true"
              style={{
                position: 'absolute',
                inset: 0,
                width: '100%',
                height: '100%',
                pointerEvents: 'none',
                zIndex: 0,
              }}
            >
              {lines.map((line) => (
                <path
                  key={line.id}
                  d={line.d}
                  fill="none"
                  stroke={line.color}
                  strokeWidth={line.active ? 1.8 : 1.1}
                  strokeOpacity={line.active ? 0.55 : 0.22}
                />
              ))}
            </svg>

            <div style={{ position: 'relative', zIndex: 1 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '8px' }}>
                <span className="pill pill-indigo" style={{ fontSize: '0.66rem', padding: '2px 7px' }}>
                  {LAYER_META[0].tag}
                </span>
                <span style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  {LAYER_META[0].title}
                </span>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                {visiblePapers.map((node) => {
                  const isActive = activePaperId === node.id
                  const isSelected = selectedNode?.id === node.id
                  return (
                    <button
                      key={node.id}
                      ref={(el) => {
                        nodeRefs.current[node.id] = el
                      }}
                      type="button"
                      onClick={() => handleSelectNode(node)}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                        maxWidth: '100%',
                        padding: '8px 11px',
                        borderRadius: '9px',
                        background: isActive ? 'rgba(99, 102, 241, 0.2)' : 'var(--bg-surface)',
                        border: isSelected
                          ? '1px solid #ffffff'
                          : isActive
                            ? '1px solid var(--border-active)'
                            : '1px solid var(--border-subtle)',
                        color: 'var(--text-main)',
                        fontSize: '0.78rem',
                        fontWeight: 600,
                        textAlign: 'left',
                        cursor: 'pointer',
                      }}
                    >
                      <span className="status-dot" style={{ background: '#818cf8' }} />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {getNodeTitle(node)}
                      </span>
                      {isActive && <ChevronRight style={{ width: 12, height: 12, color: '#a5b4fc', flexShrink: 0 }} />}
                    </button>
                  )
                })}
              </div>
            </div>

            <div style={{ position: 'relative', zIndex: 1 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '8px' }}>
                <span className="pill pill-emerald" style={{ fontSize: '0.66rem', padding: '2px 7px' }}>
                  {LAYER_META[1].tag}
                </span>
                <span style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  {LAYER_META[1].title}
                </span>
              </div>
              {visibleL2.length === 0 ? (
                <div style={{ fontSize: '0.75rem', color: 'var(--text-dim)', paddingLeft: '4px' }}>
                  No findings or datasets linked to this paper.
                </div>
              ) : (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '7px' }}>
                  {visibleL2.map((node) => {
                    const norm = normalizeLabel(node.label)
                    const isDataset = norm === 'Dataset'
                    const isMetric = norm === 'Metric'
                    const isSelected = selectedNode?.id === node.id
                    const dotColor = isDataset ? '#fbbf24' : isMetric ? '#f59e0b' : '#34d399'
                    return (
                      <button
                        key={node.id}
                        ref={(el) => {
                          nodeRefs.current[node.id] = el
                        }}
                        type="button"
                        onClick={() => handleSelectNode(node)}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '6px',
                          maxWidth: '100%',
                          padding: '6px 10px',
                          borderRadius: '8px',
                          background: isSelected ? 'rgba(52, 211, 153, 0.16)' : 'var(--bg-surface)',
                          border: isSelected
                            ? `1px solid ${dotColor}`
                            : '1px solid var(--border-subtle)',
                          color: 'var(--text-secondary)',
                          fontSize: '0.75rem',
                          textAlign: 'left',
                          cursor: 'pointer',
                        }}
                      >
                        <span className="status-dot" style={{ background: dotColor }} />
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '280px' }}>
                          {getNodeTitle(node)}
                        </span>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>

            <div style={{ position: 'relative', zIndex: 1 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '8px' }}>
                <span className="pill pill-cyan" style={{ fontSize: '0.66rem', padding: '2px 7px' }}>
                  {LAYER_META[2].tag}
                </span>
                <span style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  {LAYER_META[2].title}
                </span>
              </div>
              {visibleL3.length === 0 ? (
                <div style={{ fontSize: '0.75rem', color: 'var(--text-dim)', paddingLeft: '4px' }}>
                  No concepts linked to this paper.
                </div>
              ) : (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '7px' }}>
                  {visibleL3.map((node) => {
                    const isSelected = selectedNode?.id === node.id
                    return (
                      <button
                        key={node.id}
                        ref={(el) => {
                          nodeRefs.current[node.id] = el
                        }}
                        type="button"
                        onClick={() => handleSelectNode(node)}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '6px',
                          maxWidth: '100%',
                          padding: '6px 10px',
                          borderRadius: '8px',
                          background: isSelected ? 'rgba(34, 211, 238, 0.16)' : 'var(--bg-surface)',
                          border: isSelected
                            ? '1px solid #22d3ee'
                            : '1px solid var(--border-subtle)',
                          color: 'var(--text-secondary)',
                          fontSize: '0.75rem',
                          textAlign: 'left',
                          cursor: 'pointer',
                        }}
                      >
                        <span className="status-dot" style={{ background: '#22d3ee' }} />
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '280px' }}>
                          {getNodeTitle(node)}
                        </span>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>

            {visibleEvidence.length > 0 && (
              <div style={{ position: 'relative', zIndex: 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '8px' }}>
                  <span className="pill pill-rose" style={{ fontSize: '0.66rem', padding: '2px 7px' }}>
                    L4
                  </span>
                  <span style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                    Evidence
                  </span>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '7px' }}>
                  {visibleEvidence.map((node) => {
                    const isSelected = selectedNode?.id === node.id
                    return (
                      <button
                        key={node.id}
                        ref={(el) => {
                          nodeRefs.current[node.id] = el
                        }}
                        type="button"
                        onClick={() => handleSelectNode(node)}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '6px',
                          maxWidth: '100%',
                          padding: '6px 10px',
                          borderRadius: '8px',
                          background: isSelected ? 'rgba(251, 113, 133, 0.16)' : 'var(--bg-surface)',
                          border: isSelected
                            ? '1px solid #fb7185'
                            : '1px solid var(--border-subtle)',
                          color: 'var(--text-secondary)',
                          fontSize: '0.72rem',
                          textAlign: 'left',
                          cursor: 'pointer',
                        }}
                      >
                        <span className="status-dot" style={{ background: '#fb7185' }} />
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '320px' }}>
                          {getNodeTitle(node)}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
          </>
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
            <span className="pill pill-cyan">{normalizeLabel(selectedNode.label)}</span>
            <button
              type="button"
              onClick={() => setSelectedNode(null)}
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
          {normalizeLabel(selectedNode.label) === 'Metric' && (
            <div style={{ color: 'var(--accent-amber)', marginTop: '4px' }}>
              Value: {selectedNode.properties?.value || 'n/a'}
            </div>
          )}
          {normalizeLabel(selectedNode.label) === 'Evidence' && (
            <>
              <div style={{ color: 'var(--text-muted)', marginTop: '4px', lineHeight: 1.45 }}>
                {selectedNode.properties?.text}
              </div>
              <div style={{ color: 'var(--text-dim)', marginTop: '4px', fontSize: '0.72rem' }}>
                Chunk: {selectedNode.properties?.uid}
                {selectedNode.properties?.chunk_index !== undefined
                  ? ` · index ${selectedNode.properties.chunk_index}`
                  : ''}
              </div>
            </>
          )}
          {onRemovePaperFromGraph && normalizeLabel(selectedNode.label) === 'Paper' && (
            <div style={{ marginTop: '10px', paddingTop: '8px', borderTop: '1px solid var(--border-subtle)', display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type="button"
                disabled={isRemovingNode}
                onClick={async () => {
                  const uid = selectedNode.properties?.uid || selectedNode.id
                  setIsRemovingNode(true)
                  try {
                    await onRemovePaperFromGraph(uid)
                    setSelectedNode(null)
                  } finally {
                    setIsRemovingNode(false)
                  }
                }}
                className="btn-secondary"
                style={{
                  padding: '5px 10px',
                  fontSize: '0.72rem',
                  color: '#fda4af',
                  borderColor: 'rgba(251, 113, 133, 0.3)',
                }}
              >
                <Trash2 style={{ width: 12, height: 12 }} />
                <span>{isRemovingNode ? 'Removing...' : 'Remove from Graph & Library'}</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
