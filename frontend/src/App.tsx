import { useState, useEffect, useRef } from 'react'
import { useQuery, useMutation } from '@tanstack/react-query'
import { AgentStep, ChatMessage, ChatMode, Library, Paper, SubgraphData } from './types.ts'
import { askAgent, askQuick } from './api.ts'
import { PaperList } from './components/PaperList.tsx'
import { ResearchChat } from './components/ResearchChat.tsx'
import { GraphCanvas } from './components/GraphCanvas.tsx'
import {
  BrainCircuit,
  RefreshCw,
  PanelRightClose,
  PanelRightOpen,
  Plus,
} from 'lucide-react'

export default function App() {
  const [showGraph, setShowGraph] = useState<boolean>(true)
  const [activeLibraryUid, setActiveLibraryUid] = useState<string>('lib_default')
  const [selectedPaperUid, setSelectedPaperUid] = useState<string | null>(null)
  const [chatMode, setChatMode] = useState<ChatMode>('agent')
  const [liveSteps, setLiveSteps] = useState<AgentStep[]>([])
  const requestRef = useRef<AbortController | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [activeSubgraph, setActiveSubgraph] = useState<SubgraphData>({ nodes: [], edges: [] })

  const { data: libraries = [], refetch: refetchLibraries } = useQuery<Library[]>({
    queryKey: ['libraries'],
    queryFn: async () => {
      const res = await fetch('/api/libraries')
      if (!res.ok) return []
      return res.json()
    },
    refetchInterval: 10000,
  })

  const { data: papers = [], refetch: refetchPapers } = useQuery<Paper[]>({
    queryKey: ['papers', activeLibraryUid],
    queryFn: async () => {
      const res = await fetch(`/api/papers?library_uid=${encodeURIComponent(activeLibraryUid)}`)
      if (!res.ok) return []
      return res.json()
    },
    refetchInterval: 5000,
  })

  const { data: globalGraph, refetch: refetchGraph } = useQuery<SubgraphData>({
    queryKey: ['graph', activeLibraryUid, selectedPaperUid],
    queryFn: async () => {
      const url = selectedPaperUid
        ? `/api/graph?paper_uid=${encodeURIComponent(selectedPaperUid)}`
        : `/api/graph?library_uid=${encodeURIComponent(activeLibraryUid)}`
      const res = await fetch(url)
      if (!res.ok) return { nodes: [], edges: [] }
      return res.json()
    },
  })

  useEffect(() => {
    if (globalGraph) {
      setActiveSubgraph(globalGraph)
    }
  }, [globalGraph])

  const chatMutation = useMutation({
    mutationFn: async ({ text, signal }: { text: string; signal: AbortSignal }) => {
      const body = { message: text, paper_uid: selectedPaperUid, library_uid: activeLibraryUid }
      return chatMode === 'agent' ? askAgent(body, signal, setLiveSteps) : askQuick(body, signal)
    },
    onSuccess: (answer, { signal }) => {
      if (signal.aborted) return
      setMessages((prev) => [...prev, answer])
      if (answer.subgraph && answer.subgraph.nodes.length > 0) setActiveSubgraph(answer.subgraph)
    },
    onError: (err: unknown, { signal }) => {
      if (signal.aborted) return
      const message = err instanceof Error ? err.message : 'The question could not be answered.'
      setMessages((prev) => [
        ...prev,
        { role: 'assistant', content: `Error: ${message}`, steps: liveSteps, created_at: new Date().toISOString() },
      ])
    },
  })

  const cancelRequest = () => {
    requestRef.current?.abort()
    setLiveSteps([])
  }

  const handleStop = () => {
    setMessages((prev) => [
      ...prev,
      { role: 'assistant', content: 'Stopped.', steps: liveSteps, created_at: new Date().toISOString() },
    ])
    cancelRequest()
  }

  const handleSendMessage = (text: string) => {
    setMessages((prev) => [
      ...prev,
      {
        role: 'user',
        content: text,
        created_at: new Date().toISOString(),
      },
    ])
    setLiveSteps([])
    requestRef.current = new AbortController()
    chatMutation.mutate({ text, signal: requestRef.current.signal })
  }

  const handleStartNewSession = () => {
    cancelRequest()
    setMessages([])
    if (globalGraph) {
      setActiveSubgraph(globalGraph)
    }
  }

  const handleSelectLibrary = (libraryUid: string) => {
    setActiveLibraryUid(libraryUid)
    setSelectedPaperUid(null)
    cancelRequest()
    setMessages([])
  }

  const handleCreateLibrary = async (name: string) => {
    const res = await fetch('/api/libraries', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    })
    if (!res.ok) throw new Error('Failed to create library')
    const created: Library = await res.json()
    await refetchLibraries()
    handleSelectLibrary(created.library_uid)
  }

  const handleDeleteLibrary = async (libraryUid: string) => {
    const res = await fetch(`/api/libraries/${encodeURIComponent(libraryUid)}`, {
      method: 'DELETE',
    })
    if (!res.ok) throw new Error('Failed to delete library')
    await refetchLibraries()
    handleSelectLibrary('lib_default')
  }

  const handleDeletePaper = async (paperUid: string) => {
    const res = await fetch(`/api/papers/${encodeURIComponent(paperUid)}`, {
      method: 'DELETE',
    })
    if (!res.ok) {
      throw new Error('Failed to remove paper')
    }
    if (selectedPaperUid === paperUid) {
      setSelectedPaperUid(null)
    }
    await Promise.all([refetchLibraries(), refetchPapers(), refetchGraph()])
  }

  const activeLibrary = libraries.find((l) => l.library_uid === activeLibraryUid) || null
  const activeLibraryName = activeLibrary?.name || 'General Library'
  const selectedPaper = papers.find((p) => p.paper_uid === selectedPaperUid) || null
  const indexedCount = papers.filter((p) => p.status === 'indexed').length

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', background: 'var(--bg-primary)' }}>
      <header
        style={{
          height: '56px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0 20px',
          borderBottom: '1px solid var(--border-subtle)',
          background: 'var(--bg-secondary)',
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <div
            style={{
              width: 32,
              height: 32,
              borderRadius: '9px',
              background: 'linear-gradient(135deg, #6366f1, #8b5cf6)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <BrainCircuit style={{ width: 18, height: 18, color: '#ffffff' }} />
          </div>
          <span style={{ fontSize: '0.95rem', fontWeight: 700, color: 'var(--text-main)', letterSpacing: '-0.01em' }}>
            AI Researcher
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <button
            type="button"
            onClick={handleStartNewSession}
            className="btn-secondary"
            style={{ padding: '6px 11px', fontSize: '0.78rem' }}
            title="Start a fresh chat"
          >
            <Plus style={{ width: 14, height: 14 }} />
            <span>New Chat</span>
          </button>

          <button
            type="button"
            onClick={() => setShowGraph((v) => !v)}
            className={`btn-secondary ${showGraph ? 'active' : ''}`}
            style={{
              padding: '6px 11px',
              fontSize: '0.78rem',
              borderColor: showGraph ? 'var(--border-active)' : undefined,
              color: showGraph ? '#c7d2fe' : undefined,
            }}
            title={showGraph ? 'Hide Knowledge Graph' : 'Show Knowledge Graph'}
          >
            {showGraph ? <PanelRightClose style={{ width: 14, height: 14 }} /> : <PanelRightOpen style={{ width: 14, height: 14 }} />}
            <span>Graph</span>
          </button>

          <button
            type="button"
            onClick={() => {
              refetchLibraries()
              refetchPapers()
              refetchGraph()
            }}
            className="btn-ghost"
            style={{ padding: '6px 8px' }}
            title="Sync libraries, papers, and graph"
          >
            <RefreshCw style={{ width: 14, height: 14 }} />
          </button>
        </div>
      </header>

      <main style={{ flex: 1, padding: '14px', overflow: 'hidden' }}>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: showGraph ? '290px 1fr 380px' : '290px 1fr',
            gap: '14px',
            height: '100%',
          }}
        >
          <section style={{ height: '100%', overflow: 'hidden' }}>
            <PaperList
              libraries={libraries}
              activeLibraryUid={activeLibraryUid}
              onSelectLibrary={handleSelectLibrary}
              onCreateLibrary={handleCreateLibrary}
              onDeleteLibrary={handleDeleteLibrary}
              papers={papers}
              selectedPaperUid={selectedPaperUid}
              onSelectPaper={setSelectedPaperUid}
              onUploadSuccess={() => {
                refetchLibraries()
                refetchPapers()
                refetchGraph()
              }}
              onDeletePaper={handleDeletePaper}
            />
          </section>

          <section style={{ height: '100%', overflow: 'hidden' }}>
            <ResearchChat
              messages={messages}
              activeLibraryName={activeLibraryName}
              selectedPaper={selectedPaper}
              indexedCount={indexedCount}
              onClearPaperFilter={() => setSelectedPaperUid(null)}
              onSendMessage={handleSendMessage}
              isLoading={chatMutation.isPending}
              mode={chatMode}
              onModeChange={setChatMode}
              liveSteps={liveSteps}
              onStop={handleStop}
            />
          </section>

          {showGraph && (
            <section style={{ height: '100%', overflow: 'hidden' }}>
              <GraphCanvas
                data={activeSubgraph}
                selectedPaperUid={selectedPaperUid}
                onRemovePaperFromGraph={handleDeletePaper}
              />
            </section>
          )}
        </div>
      </main>
    </div>
  )
}
