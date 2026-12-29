import { Suspense, lazy, useEffect, useState, useRef } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { AgentStep, ChatMessage, ChatMode, ChatSummary, Citation, Library, Memory, NewNote, Paper, Plan, PlanStep, SubgraphData, Tool, ToolForm } from './types.ts'
import { addFromArxiv, askAgent, askAuto, askPlan, cancelPlan, changeNote, deleteChat, deleteNote, findPapers, listChats, markRead, readChat, readFile, readMemory, readMemoryGraph, saveAnswer, saveNote, runPlan, runTask, writeReview } from './api.ts'
import { arxivId } from './literature.ts'
import { MODES, openTool } from './tasks.ts'
import { ChatHistory } from './components/ChatHistory.tsx'
import { PaperList } from './components/PaperList.tsx'
import { FilesPage } from './components/FilesPage.tsx'
import { ResearchChat } from './components/ResearchChat.tsx'
import { GraphCanvas } from './components/GraphCanvas.tsx'
import { MemoryPanel } from './components/MemoryPanel.tsx'
import { PanelErrorBoundary } from './components/PanelErrorBoundary.tsx'
import { SettingsDialog } from './components/SettingsDialog.tsx'
import { SidePanel, SideTab } from './components/SidePanel.tsx'
import { Splitter } from './components/Splitter.tsx'
import { ToolsDialog } from './components/ToolsDialog.tsx'
import { DEFAULTS, LEFT, RIGHT, loadPreferences, savePreferences, showTextSize } from './preferences.ts'
import {
  BrainCircuit,
  FileText,
  Files,
  NotebookPen,
  RefreshCw,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  Settings,
  Wrench,
} from 'lucide-react'

// pdf.js is large, so it loads when the first source is opened.
const PdfViewer = lazy(() => import('./components/PdfViewer.tsx'))

const EMPTY_FORM: ToolForm = { tool: 'compare', text: '', paper_uids: [], file_uids: [] }

interface Asked {
  text: string
  mode: ChatMode
  paperUid: string | null
  signal: AbortSignal
  /** The form of the tool to run. */
  form?: ToolForm
  /** The user has already said what the question means. */
  clarified?: boolean
  /** Not from memory. */
  fresh?: boolean
  /** A plan the user approved, with their changes. Then there is no new question. */
  approved?: { uid: string; steps: PlanStep[] }
}

export default function App() {
  const [preferences, setPreferences] = useState(loadPreferences)
  const [showsSettings, setShowsSettings] = useState(false)
  useEffect(() => {
    showTextSize(preferences.textSize)
    savePreferences(preferences)
  }, [preferences])
  const [panelOpen, setPanelOpen] = useState(false)
  const [tab, setTab] = useState<SideTab>('pdf')
  const [openSource, setOpenSource] = useState<Citation | null>(null)
  const [activeLibraryUid, setActiveLibraryUid] = useState<string>('lib_default')
  const [selectedPaperUid, setSelectedPaperUid] = useState<string | null>(null)
  const [chatMode, setChatMode] = useState<(typeof MODES)[number]['id']>('auto')
  const [input, setInput] = useState('')
  const [storedForm, setToolForm] = useState(EMPTY_FORM)
  /** Who opened the tools, or null while they are closed. */
  const [toolsOpenedBy, setToolsOpenedBy] = useState<'user' | 'chat' | null>(null)
  const [liveSteps, setLiveSteps] = useState<AgentStep[]>([])
  const requestRef = useRef<AbortController | null>(null)
  const openRef = useRef<string | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [pickedAnswer, setPickedAnswer] = useState<number | null>(null)
  const [chatUid, setChatUid] = useState<string | null>(null)
  const [fileUid, setFileUid] = useState<string | null>(null)
  /** The open file has changes that are not saved. */
  const unsaved = useRef(false)
  const queries = useQueryClient()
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
  const toolForm = { ...storedForm, paper_uids: storedForm.paper_uids.filter((uid) => indexedPapers.some((p) => p.paper_uid === uid)) }
  const showTool = (tool: Tool, form = toolForm) => setToolForm(openTool(form, tool, indexedPapers.map((p) => p.paper_uid)))
  const openTools = (tool: Tool) => {
    showTool(tool)
    setToolsOpenedBy('user')
  }

  const { data: chats = [], error: chatsError, refetch: refetchChats } = useQuery<ChatSummary[]>({
    queryKey: ['chats', activeLibraryUid],
    queryFn: () => listChats(activeLibraryUid),
  })

  const showsMemory = panelOpen && tab === 'memory'
  const showsFiles = panelOpen && tab === 'files'
  const showsPaper = panelOpen && !showsMemory && !showsFiles
  const showFiles = () => {
    setTab('files')
    setPanelOpen(true)
  }
  const { data: memory, error: memoryError } = useQuery<Memory>({
    queryKey: ['memory', activeLibraryUid],
    queryFn: () => readMemory(activeLibraryUid),
    enabled: showsMemory,
  })
  const { data: memoryGraph, error: memoryGraphError } = useQuery<SubgraphData>({
    queryKey: ['memory-graph', activeLibraryUid],
    queryFn: () => readMemoryGraph(activeLibraryUid),
    enabled: showsMemory,
  })
  const changeMemory = async (change: Promise<void>) => {
    await change
    // The panel may be closed now, or closing. It must not show the old notes when it opens again.
    await Promise.all([refetchPapers(), ...['memory', 'memory-graph'].map((name) => queries.invalidateQueries({ queryKey: [name, activeLibraryUid] }))])
  }

  const chatMutation = useMutation({
    mutationFn: async ({ text, mode, paperUid, signal, form, clarified, fresh, approved }: Asked) => {
      if (approved) return runPlan(approved.uid, approved.steps, signal, setLiveSteps)
      const shared = { message: text, library_uid: activeLibraryUid, chat_uid: chatUid }
      if (mode === 'literature') return findPapers({ ...shared, paper_uid: null }, signal, setLiveSteps)
      if (form?.tool === 'review') return writeReview({ library_uid: activeLibraryUid, topic: text, paper_uids: form.paper_uids, file_uids: form.file_uids, chat_uid: chatUid }, signal, setLiveSteps)
      if (form) return runTask({ ...shared, task: form.tool, paper_uids: form.paper_uids }, signal, setLiveSteps)
      const body = { ...shared, paper_uid: paperUid }
      if (mode === 'plan') return askPlan(body, !clarified, signal, setLiveSteps)
      return (mode === 'auto' ? askAuto : askAgent)({ ...body, fresh }, signal, setLiveSteps)
    },
    onSettled: () => refetchChats(),
    onSuccess: (answer, { text, signal, form, approved }) => {
      if (signal.aborted) return
      if ('paper_uids' in answer) {
        // Nothing was answered, so the question goes to the form of the tool, where it can be run.
        setMessages((prev) => prev.slice(0, -1))
        showTool(answer.task, { ...EMPTY_FORM, text: answer.topic ?? text, paper_uids: answer.paper_uids })
        setToolsOpenedBy('chat')
        return
      }
      // After an error the form keeps what was filled in.
      if (form) setToolForm(EMPTY_FORM)
      if (answer.file_uid) void queries.invalidateQueries({ queryKey: ['files', activeLibraryUid] })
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

  const handleSendMessage = (text: string) => {
    ask(text, chatMode, selectedPaperUid)
    setInput('')
  }

  const handleRunTool = (form: ToolForm) => {
    setToolsOpenedBy(null)
    ask(form.text, form.tool, null, { form })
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

  const ask = (text: string, mode: ChatMode, paperUid: string | null, options: Pick<Asked, 'clarified' | 'fresh' | 'form'> = {}) => {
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
    // An open file does not belong to a chat, so it stays.
    if (tab !== 'files') setPanelOpen(false)
  }

  const handleNewChat = () => handleStartNewSession()

  const handleOpenChat = async (uid: string) => {
    openRef.current = uid
    const chat = await readChat(uid)
    if (openRef.current !== uid) return // Another chat was picked while this one was loading.
    if (chat.library_uid !== activeLibraryUid && !mayLeaveFile()) return
    handleStartNewSession()
    setActiveLibraryUid(chat.library_uid)
    if (chat.library_uid !== activeLibraryUid) {
      setSelectedPaperUid(null)
      setFileUid(null)
    }
    setMessages(chat.messages)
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
    const uids = window.location.hash.slice(1).split('&')
    const chat = uids.find((uid) => uid.startsWith('chat_'))
    const file = uids.find((uid) => uid.startsWith('file_'))
    const open = async () => {
      if (chat) await handleOpenChat(chat).catch(() => setChatUid(null))
      if (!file) return
      showFiles()
      const { library_uid } = await readFile(file)
      setActiveLibraryUid(library_uid)
      setFileUid(file)
    }
    // A file that is gone leaves the list of files open.
    open().catch(() => {})
  })

  // The address keeps the open chat and file, so reloading the page brings it back. This runs after the effect that reads it.
  useEffect(() => {
    const uids = [chatUid, showsFiles ? fileUid : null].filter(Boolean).join('&')
    window.history.replaceState(null, '', uids ? `#${uids}` : window.location.pathname)
  }, [showsFiles, fileUid, chatUid])

  const mayLeaveFile = () => !unsaved.current || window.confirm('The open file has changes that are not saved. Leave without saving them?')

  const handleSaveFile = async (answer: ChatMessage) => {
    if (!chatUid) throw new Error('This answer is not in a saved chat.')
    const file = await saveAnswer(chatUid, answer.created_at)
    queries.setQueryData(['file', file.file_uid], file)
    await queries.invalidateQueries({ queryKey: ['files', activeLibraryUid] })
    return file.file_uid
  }

  const handleSelectLibrary = (libraryUid: string) => {
    if (libraryUid !== activeLibraryUid && !mayLeaveFile()) return
    setActiveLibraryUid(libraryUid)
    setSelectedPaperUid(null)
    setFileUid(null)
    setToolForm(EMPTY_FORM)
    handleStartNewSession()
  }

  const handleCreateLibrary = async (name: string) => {
    const res = await fetch('/api/libraries', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    })
    if (!res.ok) throw new Error('Failed to create project')
    const created: Library = await res.json()
    await refetchLibraries()
    handleSelectLibrary(created.library_uid)
  }

  const handleDeleteLibrary = async (libraryUid: string) => {
    const res = await fetch(`/api/libraries/${encodeURIComponent(libraryUid)}`, {
      method: 'DELETE',
    })
    if (!res.ok) throw new Error('Failed to delete project')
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
  const activeLibraryName = activeLibrary?.name || 'General'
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
              background: 'var(--accent-primary)',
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

          <button type="button" onClick={() => openTools(toolForm.tool)} className="btn-secondary" style={{ padding: '6px 11px', fontSize: '0.78rem' }} title="Compare papers, find gaps or write a literature review">
            <Wrench style={{ width: 14, height: 14 }} />
            <span>Tools</span>
          </button>

          <button
            type="button"
            onClick={() => (showsFiles ? setPanelOpen(false) : showFiles())}
            aria-pressed={showsFiles}
            className="btn-secondary"
            style={{
              padding: '6px 11px',
              fontSize: '0.78rem',
              borderColor: showsFiles ? 'var(--border-active)' : undefined,
              color: showsFiles ? 'var(--accent-primary)' : undefined,
            }}
            title={showsFiles ? 'Hide the files' : 'Your comparisons, gaps and literature reviews'}
          >
            <Files style={{ width: 14, height: 14 }} />
            <span>Files</span>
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
              color: showsMemory ? 'var(--accent-primary)' : undefined,
            }}
            title="Your notes and the papers you have read"
          >
            <NotebookPen style={{ width: 14, height: 14 }} />
            <span>Notes</span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (showsMemory || tab === 'files') setTab('pdf')
              setPanelOpen(!showsPaper)
            }}
            className={`btn-secondary ${showsPaper ? 'active' : ''}`}
            style={{
              padding: '6px 11px',
              fontSize: '0.78rem',
              borderColor: showsPaper ? 'var(--border-active)' : undefined,
              color: showsPaper ? 'var(--accent-primary)' : undefined,
            }}
            title={showsPaper ? 'Hide the paper' : 'Show the paper'}
          >
            {showsPaper ? <PanelRightClose style={{ width: 14, height: 14 }} /> : <PanelRightOpen style={{ width: 14, height: 14 }} />}
            <span>Paper</span>
          </button>

          <button
            type="button"
            onClick={() => {
              refetchLibraries()
              refetchPapers()
            }}
            className="btn-ghost"
            style={{ padding: '6px 8px' }}
            title="Sync projects and papers"
          >
            <RefreshCw style={{ width: 14, height: 14 }} />
          </button>

          <button type="button" onClick={() => setShowsSettings(true)} className="btn-ghost" style={{ padding: '6px 8px' }} title="Settings" aria-label="Settings">
            <Settings style={{ width: 14, height: 14 }} />
          </button>
        </div>
      </header>

      {toolsOpenedBy && (
        <ToolsDialog
          form={toolForm}
          onChange={setToolForm}
          onPickTool={showTool}
          papers={indexedPapers}
          libraryUid={activeLibraryUid}
          fromChat={toolsOpenedBy === 'chat'}
          busy={chatMutation.isPending}
          onRun={handleRunTool}
          onClose={() => setToolsOpenedBy(null)}
        />
      )}
      {showsSettings && <SettingsDialog preferences={preferences} onPreferences={setPreferences} onClose={() => setShowsSettings(false)} />}

      <main style={{ flex: 1, padding: '14px', overflow: 'hidden' }}>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: `${preferences.left}px 14px ${panelOpen ? `minmax(0, ${1 - preferences.right}fr) 14px minmax(0, ${preferences.right}fr)` : 'minmax(0, 1fr)'}`,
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
              onOpenPaper={(paper) => openInPanel({ number: 0, chunk_uid: `whole ${paper.paper_uid}`, paper_uid: paper.paper_uid, title: paper.title, text: '' })}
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

          <Splitter
            label="Width of the papers and chats"
            value={preferences.left}
            {...LEFT}
            step={20}
            valueAt={(x) => x - 7}
            onChange={(left) => setPreferences((p) => ({ ...p, left }))}
            onReset={() => setPreferences((p) => ({ ...p, left: DEFAULTS.left }))}
          />

          <section style={{ height: '100%', overflow: 'hidden' }}>
            <ResearchChat
              messages={messages}
              activeLibraryName={activeLibraryName}
              selectedPaper={selectedPaper}
              indexedPapers={indexedPapers}
              onClearPaperFilter={() => setSelectedPaperUid(null)}
              input={input}
              onInputChange={setInput}
              onSendMessage={handleSendMessage}
              runningMode={chatMutation.isPending ? chatMutation.variables.mode : null}
              mode={chatMode}
              onModeChange={setChatMode}
              onOpenTool={openTools}
              liveSteps={liveSteps}
              onStop={handleStop}
              papers={papers}
              addedPapers={addedPapers}
              onFindPapers={(question) => ask(question, 'literature', null)}
              onAddPaper={handleAddPaper}
              onAskAgain={handleAskAgain}
              onSearchAgain={(question) => ask(question, chatMode === 'agent' ? 'agent' : 'auto', selectedPaperUid, { fresh: true })}
              onSaveNote={(note: NewNote) => changeMemory(saveNote(activeLibraryUid, note))}
              onSaveFile={handleSaveFile}
              onOpenFile={(uid) => { if (mayLeaveFile()) { setFileUid(uid); showFiles() } }}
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
            <Splitter
              label="Width of the side panel"
              value={preferences.right}
              {...RIGHT}
              step={-0.04}
              valueAt={(x, width) => (width - x - 7) / (width - preferences.left - 28)}
              onChange={(right) => setPreferences((p) => ({ ...p, right }))}
              onReset={() => setPreferences((p) => ({ ...p, right: DEFAULTS.right }))}
            />
          )}
          <section hidden={!panelOpen} style={{ height: '100%', overflow: 'hidden' }}>
            <SidePanel tab={tab} hasGraph={tab === 'graph' || !!messages[shownAnswer]?.subgraph?.nodes.length} onTabChange={setTab} onClose={() => setPanelOpen(false)}>
              {/* Stays on the page while it is hidden, so a review goes on and unsaved text is kept. */}
              <div hidden={tab !== 'files'} style={{ flex: 1, minHeight: 0 }}>
                <FilesPage
                  key={activeLibraryUid}
                  libraryUid={activeLibraryUid}
                  openUid={fileUid}
                  onOpen={setFileUid}
                  onUnsaved={(has) => { unsaved.current = has }}
                  paperTitle={paperTitle}
                  onOpenSource={openInPanel}
                />
              </div>
              {!panelOpen || tab === 'files' ? null : tab === 'pdf' && openSource ? (
                <PanelErrorBoundary key={openSource.chunk_uid}>
                  <Suspense fallback={<div className="panel-empty">Loading the PDF viewer...</div>}>
                    <PdfViewer source={openSource} title={paperTitle(openSource)} />
                  </Suspense>
                </PanelErrorBoundary>
              ) : tab === 'pdf' ? (
                <div className="panel-empty">
                  <FileText style={{ width: 28, height: 28, opacity: 0.4 }} />
                  <p>Click a source number in an answer to see the passage it comes from, or the open book next to a paper to read it.</p>
                </div>
              ) : tab === 'memory' ? (
                <MemoryPanel
                  memory={memory}
                  graph={memoryGraph}
                  error={memoryError?.message ?? memoryGraphError?.message ?? null}
                  papers={papers}
                  onSaveNote={(text) => changeMemory(saveNote(activeLibraryUid, { text, question: null, paper_uids: [] }))}
                  onChangeNote={(uid, text) => changeMemory(changeNote(uid, text))}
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
        </div>
      </main>
    </div>
  )
}
