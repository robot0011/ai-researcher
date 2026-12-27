import { Suspense, lazy, useEffect, useState, useRef } from 'react'
import { useQuery, useMutation } from '@tanstack/react-query'
import { AgentStep, ChatMessage, ChatMode, ChatSummary, Citation, Library, Memory, NewNote, Paper, Plan, PlanStep, SubgraphData } from './types.ts'
import { addFromArxiv, askAgent, askAuto, askPlan, cancelPlan, deleteChat, deleteNote, findPapers, listChats, markRead, readChat, readMemory, readMemoryGraph, readReview, saveNote, runPlan, runTask } from './api.ts'
import { arxivId } from './literature.ts'
import { isTask } from './tasks.ts'
import { ChatHistory } from './components/ChatHistory.tsx'
import { PaperList } from './components/PaperList.tsx'
import { ReviewPage } from './components/ReviewPage.tsx'
import { ResearchChat } from './components/ResearchChat.tsx'
import { GraphCanvas } from './components/GraphCanvas.tsx'
import { MemoryPanel } from './components/MemoryPanel.tsx'
import { PanelErrorBoundary } from './components/PanelErrorBoundary.tsx'
import { SidePanel, SideTab } from './components/SidePanel.tsx'
import {
  BookOpenText,
  BrainCircuit,
  FileText,
  NotebookPen,
  RefreshCw,
  PanelRightClose,
  PanelRightOpen,
  Plus,
} from 'lucide-react'

// pdf.js is large, so it loads when the first source is opened.
const PdfViewer = lazy(() => import('./components/PdfViewer.tsx'))

interface Asked {
  text: string
  mode: ChatMode
  paperUid: string | null
  signal: AbortSignal
  /** The user has already said what the question means. */
  clarified?: boolean
  /** Not from memory. */
  fresh?: boolean
  /** A plan the user approved, with their changes. Then there is no new question. */
  approved?: { uid: string; steps: PlanStep[] }
}

export default function App() {
  const [panelOpen, setPanelOpen] = useState(false)
  const [tab, setTab] = useState<SideTab>('pdf')
  const [openSource, setOpenSource] = useState<Citation | null>(null)
  const [activeLibraryUid, setActiveLibraryUid] = useState<string>('lib_default')
  const [selectedPaperUid, setSelectedPaperUid] = useState<string | null>(null)
  const [chatMode, setChatMode] = useState<ChatMode>('auto')
  const [pickingForAuto, setPickingForAuto] = useState(false)
  const [input, setInput] = useState('')
  const [taskPapers, setTaskPapers] = useState<string[]>([])
  const [liveSteps, setLiveSteps] = useState<AgentStep[]>([])
  const requestRef = useRef<AbortController | null>(null)
  const openRef = useRef<string | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [pickedAnswer, setPickedAnswer] = useState<number | null>(null)
  const [chatUid, setChatUid] = useState<string | null>(null)
  const [showsReviews, setShowsReviews] = useState(false)
  const [reviewUid, setReviewUid] = useState<string | null>(null)
  const [addedPapers, setAddedPapers] = useState<Record<string, string>>({})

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

  const indexedPapers = papers.filter((p) => p.status === 'indexed')
  // A picked paper can be deleted, or belong to the library that was open before.
  const pickedPapers = taskPapers.filter((uid) => indexedPapers.some((p) => p.paper_uid === uid))

  const { data: chats = [], error: chatsError, refetch: refetchChats } = useQuery<ChatSummary[]>({
    queryKey: ['chats', activeLibraryUid],
    queryFn: () => listChats(activeLibraryUid),
  })

  const showsMemory = panelOpen && tab === 'memory'
  const showsPaper = panelOpen && !showsMemory
  const { data: memory, error: memoryError, refetch: refetchMemory } = useQuery<Memory>({
    queryKey: ['memory', activeLibraryUid],
    queryFn: () => readMemory(activeLibraryUid),
    enabled: showsMemory,
  })
  const { data: memoryGraph, error: memoryGraphError, refetch: refetchMemoryGraph } = useQuery<SubgraphData>({
    queryKey: ['memory-graph', activeLibraryUid],
    queryFn: () => readMemoryGraph(activeLibraryUid),
    enabled: showsMemory,
  })
  const changeMemory = async (change: Promise<void>) => {
    await change
    await Promise.all([refetchPapers(), ...(showsMemory ? [refetchMemory(), refetchMemoryGraph()] : [])])
  }

  const chatMutation = useMutation({
    mutationFn: async ({ text, mode, paperUid, signal, clarified, fresh, approved }: Asked) => {
      if (approved) return runPlan(approved.uid, approved.steps, signal, setLiveSteps)
      const shared = { message: text, library_uid: activeLibraryUid, chat_uid: chatUid }
      if (mode === 'literature') return findPapers({ ...shared, paper_uid: null }, signal, setLiveSteps)
      if (isTask(mode)) return runTask({ ...shared, task: mode, paper_uids: pickedPapers }, signal, setLiveSteps)
      const body = { ...shared, paper_uid: paperUid }
      if (mode === 'plan') return askPlan(body, !clarified, signal, setLiveSteps)
      return (mode === 'auto' ? askAuto : askAgent)({ ...body, fresh }, signal, setLiveSteps)
    },
    onSettled: () => refetchChats(),
    onSuccess: (answer, { text, signal, approved }) => {
      if (signal.aborted) return
      if ('task' in answer) {
        // Nothing was answered, so the question goes back to where it can be sent again.
        setMessages((prev) => prev.slice(0, -1))
        setInput(text)
        setTaskPapers(answer.paper_uids)
        setChatMode(answer.task)
        setPickingForAuto(true)
        return
      }
      setChatUid(answer.chat_uid ?? null)
      // The answer takes the place of its plan, as it does in the saved chat.
      setMessages((prev) => approved ? prev.map((m) => (m.plan?.uid === approved.uid ? answer : m)) : [...prev, answer])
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

  const handleModeChange = (mode: ChatMode) => {
    setChatMode(mode)
    setPickingForAuto(false)
  }

  const handleSendMessage = (text: string) => {
    ask(text, chatMode, selectedPaperUid)
    setInput('')
    if (pickingForAuto) handleModeChange('auto')
  }

  // The new paper is not the one the chat was focused on, so the whole library is asked.
  const handleAskAgain = (text: string) => {
    setSelectedPaperUid(null)
    ask(text, 'auto', null)
  }

  const handleAddPaper = async (suggestion: Citation) => {
    const { paper_uid } = await addFromArxiv(arxivId(suggestion), activeLibraryUid)
    setAddedPapers((all) => ({ ...all, [suggestion.chunk_uid]: paper_uid }))
    await Promise.all([refetchLibraries(), refetchPapers()])
  }

  const start = (asked: Omit<Asked, 'signal'>) => {
    setLiveSteps([])
    requestRef.current = new AbortController()
    chatMutation.mutate({ ...asked, signal: requestRef.current.signal })
  }

  const handleRunPlan = (plan: Plan, steps: PlanStep[]) => start({ text: '', mode: 'plan', paperUid: null, approved: { uid: plan.uid, steps } })

  const handleCancelPlan = async (plan: Plan) => {
    try {
      await cancelPlan(plan.uid)
      setMessages((prev) => prev.map((m) => (m.plan?.uid === plan.uid ? { ...m, plan: { ...m.plan, status: 'cancelled' } } : m)))
    } catch (err) {
      const message = err instanceof Error ? err.message : 'The plan could not be cancelled.'
      setMessages((prev) => [...prev, { role: 'assistant', content: `Error: ${message}`, created_at: new Date().toISOString() }])
    }
  }

  const ask = (text: string, mode: ChatMode, paperUid: string | null, options: Pick<Asked, 'clarified' | 'fresh'> = {}) => {
    openRef.current = null
    setPickedAnswer(null)
    setMessages((prev) => [
      ...prev,
      {
        role: 'user',
        content: text,
        created_at: new Date().toISOString(),
      },
    ])
    start({ text, mode, paperUid, ...options })
  }

  const handleStartNewSession = () => {
    cancelRequest()
    openRef.current = null
    setChatUid(null)
    setMessages([])
    setPickedAnswer(null)
    setOpenSource(null)
    setPanelOpen(false)
  }

  const handleNewChat = () => {
    handleStartNewSession()
    setShowsReviews(false)
  }

  const handleOpenChat = async (uid: string) => {
    openRef.current = uid
    const chat = await readChat(uid)
    if (openRef.current !== uid) return // Another chat was picked while this one was loading.
    handleStartNewSession()
    setActiveLibraryUid(chat.library_uid)
    if (chat.library_uid !== activeLibraryUid) {
      setSelectedPaperUid(null)
      setReviewUid(null)
    }
    setMessages(chat.messages)
    setShowsReviews(false)
    setChatUid(uid)
  }

  const handleDeleteChat = async (uid: string) => {
    await deleteChat(uid)
    if (uid === chatUid) handleStartNewSession()
    await refetchChats()
  }

  const openedFromAddress = useRef(false)
  useEffect(() => {
    if (openedFromAddress.current) return
    openedFromAddress.current = true
    const uid = window.location.hash.slice(1)
    if (uid.startsWith('chat_')) handleOpenChat(uid).catch(() => setChatUid(null))
    if (uid.startsWith('review_')) {
      readReview(uid).then((review) => {
        setActiveLibraryUid(review.library_uid)
        setReviewUid(uid)
        setShowsReviews(true)
      }).catch(() => setShowsReviews(true))
    }
  })

  // The address keeps the open chat or review, so reloading the page brings it back. This runs after the effect that reads it.
  useEffect(() => {
    const uid = showsReviews ? reviewUid : chatUid
    window.history.replaceState(null, '', uid ? `#${uid}` : window.location.pathname)
  }, [showsReviews, reviewUid, chatUid])

  const handleSelectLibrary = (libraryUid: string) => {
    setActiveLibraryUid(libraryUid)
    setSelectedPaperUid(null)
    setReviewUid(null)
    handleStartNewSession()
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
    await Promise.all([refetchLibraries(), refetchPapers()])
  }

  const shownAnswer = pickedAnswer ?? messages.findLastIndex((m) => m.role === 'assistant')

  const paperTitle = (source: Citation) =>
    source.title ?? papers.find((p) => p.paper_uid === source.paper_uid)?.title ?? (source.url ? 'arXiv paper' : 'Removed paper')

  const openInPanel = (source: Citation) => {
    setOpenSource(source)
    setTab('pdf')
    setPanelOpen(true)
  }

  const activeLibrary = libraries.find((l) => l.library_uid === activeLibraryUid) || null
  const activeLibraryName = activeLibrary?.name || 'General Library'
  const selectedPaper = papers.find((p) => p.paper_uid === selectedPaperUid) || null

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
            onClick={handleNewChat}
            className="btn-secondary"
            style={{ padding: '6px 11px', fontSize: '0.78rem' }}
            title="Start a fresh chat"
          >
            <Plus style={{ width: 14, height: 14 }} />
            <span>New Chat</span>
          </button>

          <button
            type="button"
            onClick={() => setShowsReviews(!showsReviews)}
            aria-pressed={showsReviews}
            className="btn-secondary"
            style={{
              padding: '6px 11px',
              fontSize: '0.78rem',
              borderColor: showsReviews ? 'var(--border-active)' : undefined,
              color: showsReviews ? '#c7d2fe' : undefined,
            }}
            title={showsReviews ? 'Back to the chat' : 'Write or open a literature review'}
          >
            <BookOpenText style={{ width: 14, height: 14 }} />
            <span>Reviews</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setTab('memory')
              setPanelOpen(!showsMemory)
            }}
            aria-pressed={showsMemory}
            className="btn-secondary"
            style={{
              padding: '6px 11px',
              fontSize: '0.78rem',
              borderColor: showsMemory ? 'var(--border-active)' : undefined,
              color: showsMemory ? '#c7d2fe' : undefined,
            }}
            title="Your notes and the papers you have read"
          >
            <NotebookPen style={{ width: 14, height: 14 }} />
            <span>Memory</span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (showsMemory) setTab(openSource ? 'pdf' : 'graph')
              else setPanelOpen((v) => !v)
            }}
            className={`btn-secondary ${showsPaper ? 'active' : ''}`}
            style={{
              padding: '6px 11px',
              fontSize: '0.78rem',
              borderColor: showsPaper ? 'var(--border-active)' : undefined,
              color: showsPaper ? '#c7d2fe' : undefined,
            }}
            title={showsPaper ? 'Hide the paper and graph' : 'Show the paper and graph'}
          >
            {showsPaper ? <PanelRightClose style={{ width: 14, height: 14 }} /> : <PanelRightOpen style={{ width: 14, height: 14 }} />}
            <span>Paper & graph</span>
          </button>

          <button
            type="button"
            onClick={() => {
              refetchLibraries()
              refetchPapers()
            }}
            className="btn-ghost"
            style={{ padding: '6px 8px' }}
            title="Sync libraries and papers"
          >
            <RefreshCw style={{ width: 14, height: 14 }} />
          </button>
        </div>
      </header>

      <main style={{ flex: 1, padding: '14px', overflow: 'hidden' }}>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: panelOpen ? '270px minmax(0, 1fr) minmax(0, 1.05fr)' : '290px minmax(0, 1fr)',
            gap: '14px',
            height: '100%',
          }}
        >
          <section style={{ height: '100%', overflow: 'hidden', display: 'grid', gridTemplateRows: 'minmax(0, 1fr) minmax(0, 38%)', gap: '14px' }}>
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
              }}
              onDeletePaper={handleDeletePaper}
              onMarkRead={(uid, read) => changeMemory(markRead(uid, read))}
            />
            <ChatHistory
              chats={chats}
              error={chatsError?.message ?? null}
              openChatUid={chatUid}
              onOpen={handleOpenChat}
              onDelete={handleDeleteChat}
              onNew={handleNewChat}
            />
          </section>

          {/* Both stay on the page, so looking at one does not stop what the other is doing. */}
          <section hidden={!showsReviews} style={{ height: '100%', overflow: 'hidden' }}>
            <ReviewPage
              key={activeLibraryUid}
              libraryUid={activeLibraryUid}
              libraryName={activeLibraryName}
              indexedPapers={indexedPapers}
              openUid={reviewUid}
              onOpen={setReviewUid}
              paperTitle={paperTitle}
              onOpenSource={openInPanel}
            />
          </section>
          <section hidden={showsReviews} style={{ height: '100%', overflow: 'hidden' }}>
            <ResearchChat
              messages={messages}
              activeLibraryName={activeLibraryName}
              selectedPaper={selectedPaper}
              indexedPapers={indexedPapers}
              pickedPapers={pickedPapers}
              onPickPapers={setTaskPapers}
              onClearPaperFilter={() => setSelectedPaperUid(null)}
              input={input}
              onInputChange={setInput}
              onSendMessage={handleSendMessage}
              runningMode={chatMutation.isPending ? chatMutation.variables.mode : null}
              mode={chatMode}
              pickingForAuto={pickingForAuto}
              onModeChange={handleModeChange}
              liveSteps={liveSteps}
              onStop={handleStop}
              papers={papers}
              addedPapers={addedPapers}
              onFindPapers={(question) => ask(question, 'literature', null)}
              onAddPaper={handleAddPaper}
              onAskAgain={handleAskAgain}
              onSearchAgain={(question) => ask(question, chatMode === 'agent' ? 'agent' : 'auto', selectedPaperUid, { fresh: true })}
              onSaveNote={(note: NewNote) => changeMemory(saveNote(activeLibraryUid, note))}
              onRunPlan={handleRunPlan}
              onCancelPlan={handleCancelPlan}
              onClarify={(question, meaning) => ask(`${question} (${meaning})`, 'plan', selectedPaperUid, { clarified: true })}
              graphShownFor={panelOpen && tab === 'graph' ? shownAnswer : null}
              onShowGraph={(index) => {
                setPickedAnswer(index)
                setTab('graph')
                setPanelOpen(true)
              }}
              paperTitle={paperTitle}
              openSource={panelOpen && tab === 'pdf' ? openSource : null}
              onOpenSource={openInPanel}
            />
          </section>

          {panelOpen && (
            <section style={{ height: '100%', overflow: 'hidden' }}>
              <SidePanel tab={tab} onTabChange={setTab} onClose={() => setPanelOpen(false)}>
                {tab === 'pdf' && openSource ? (
                  <PanelErrorBoundary key={openSource.chunk_uid}>
                    <Suspense fallback={<div className="panel-empty">Loading the PDF viewer...</div>}>
                      <PdfViewer source={openSource} title={paperTitle(openSource)} />
                    </Suspense>
                  </PanelErrorBoundary>
                ) : tab === 'pdf' ? (
                  <div className="panel-empty">
                    <FileText style={{ width: 28, height: 28, opacity: 0.4 }} />
                    <p>Click a source number in an answer to see the passage it comes from.</p>
                  </div>
                ) : tab === 'memory' ? (
                  <MemoryPanel
                    memory={memory}
                    graph={memoryGraph}
                    error={memoryError?.message ?? memoryGraphError?.message ?? null}
                    papers={papers}
                    onDeleteNote={(uid) => changeMemory(deleteNote(uid))}
                    onMarkRead={(uid, read) => changeMemory(markRead(uid, read))}
                  />
                ) : (
                  <GraphCanvas
                    key={messages[shownAnswer]?.created_at}
                    data={messages[shownAnswer]?.subgraph}
                    question={messages[shownAnswer - 1]?.content ?? null}
                  />
                )}
              </SidePanel>
            </section>
          )}
        </div>
      </main>
    </div>
  )
}
