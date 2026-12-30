import { AgentStep, ChatMessage, ChatSummary, Experiments, FileSummary, Memory, ModelSettings, NeedsPapers, NewNote, PaperTask, PlanStep, ProjectFile, ProposalPart, Provider, SavedChat } from './types.ts'

export interface ChatRequest {
  message: string
  library_uid: string
  paper_uid: string | null
  chat_uid: string | null
  /** Search again, also if this question was answered before. */
  fresh?: boolean
}

export interface TaskRequest {
  task: PaperTask
  message: string
  library_uid: string
  paper_uids: string[]
  chat_uid: string | null
}

type AgentEvent =
  | { type: 'calls'; calls: { id: string; tool: string; input: string }[] }
  | { type: 'results'; results: { id: string; found: number; added: number; error?: string }[] }
  | ({ type: 'answer' } & Pick<ChatMessage, 'content' | 'kind' | 'task' | 'file_uid' | 'plan' | 'options' | 'missing' | 'chat_uid' | 'citations' | 'cost' | 'stopped' | 'remembered_at' | 'created_at'>)
  | NeedsPapers
  | { type: 'file'; file: ProjectFile }
  | { type: 'error'; detail: string }

async function request(path: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(path, init)
  if (!res.ok) {
    const detail = (await res.json().catch(() => null))?.detail
    throw new Error(typeof detail === 'string' ? detail : `The server answered with status ${res.status}.`)
  }
  return res
}

const post = (path: string, body: object, signal?: AbortSignal) =>
  request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal })

export const readSettings = async (): Promise<ModelSettings> => (await request('/api/settings')).json()

export const saveProvider = async (provider: Provider, change: { url: string; model: string; key?: string }): Promise<ModelSettings> =>
  (await request(`/api/settings/${provider}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change) })).json()

export const clearProvider = async (provider: Provider): Promise<ModelSettings> =>
  (await request(`/api/settings/${provider}`, { method: 'DELETE' })).json()

/** Fails with the reason if the provider does not answer. */
export const checkProvider = async (provider: Provider): Promise<void> => {
  await request(`/api/settings/${provider}/check`, { method: 'POST' })
}

export const listChats = async (libraryUid: string): Promise<ChatSummary[]> =>
  (await request(`/api/chats?library_uid=${encodeURIComponent(libraryUid)}`)).json()

export const readChat = async (chatUid: string): Promise<SavedChat> =>
  (await request(`/api/chats/${encodeURIComponent(chatUid)}`)).json()

export const deleteChat = async (chatUid: string): Promise<void> => {
  await request(`/api/chats/${encodeURIComponent(chatUid)}`, { method: 'DELETE' })
}

export const readMemory = async (libraryUid: string): Promise<Memory> =>
  (await request(`/api/memory?library_uid=${encodeURIComponent(libraryUid)}`)).json()

export const readExperiments = async (libraryUid: string): Promise<Experiments> =>
  (await request(`/api/experiments?library_uid=${encodeURIComponent(libraryUid)}`)).json()

export const retryExperiments = async (libraryUid: string): Promise<void> => {
  await post('/api/experiments/retry', { library_uid: libraryUid })
}

export const startProposal = async (body: { library_uid: string; idea: string; file_uid: string | null; chat_uid: string | null }, signal: AbortSignal): Promise<ChatMessage> =>
  (await post('/api/proposals', body, signal)).json()

const proposalPath = (uid: string) => `/api/proposals/${encodeURIComponent(uid)}`

export const suggestPart = async (uid: string, part: ProposalPart): Promise<ChatMessage> => (await post(`${proposalPath(uid)}/suggest`, { part })).json()

export const answerPart = async (uid: string, part: ProposalPart, answer: { text: string | null; suggestion?: number }): Promise<ChatMessage> =>
  (await request(`${proposalPath(uid)}/answers/${part}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(answer) })).json()

export const writeProposal = async (uid: string): Promise<ChatMessage> => (await post(`${proposalPath(uid)}/write`, {})).json()

export const saveNote = async (libraryUid: string, note: NewNote): Promise<void> => {
  await post('/api/memory/notes', { library_uid: libraryUid, ...note })
}

export const changeNote = async (noteUid: string, text: string): Promise<void> => {
  await request(`/api/memory/notes/${encodeURIComponent(noteUid)}`, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }),
  })
}

export const deleteFact = async (factUid: string): Promise<void> => {
  await request(`/api/memory/facts/${encodeURIComponent(factUid)}`, { method: 'DELETE' })
}

export const deleteNote = async (noteUid: string): Promise<void> => {
  await request(`/api/memory/notes/${encodeURIComponent(noteUid)}`, { method: 'DELETE' })
}

export const markRead = async (paperUid: string, read: boolean): Promise<void> => {
  await request(`/api/papers/${encodeURIComponent(paperUid)}/read`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ read }),
  })
}

type OnSteps = (steps: AgentStep[]) => void

export const askAuto = async (body: ChatRequest, signal: AbortSignal, onSteps: OnSteps) =>
  readEvents(await post('/api/chat/auto', body, signal), onSteps)

export const askAgent = async (body: ChatRequest, signal: AbortSignal, onSteps: OnSteps) =>
  readEvents(await post('/api/chat/agent', body, signal), onSteps)

export const findPapers = async (body: ChatRequest, signal: AbortSignal, onSteps: OnSteps) =>
  readEvents(await post('/api/chat/literature', body, signal), onSteps)

/** `mayAsk` is false once the user has said what the question means. */
export const askPlan = async (body: ChatRequest, mayAsk: boolean, signal: AbortSignal, onSteps: OnSteps) =>
  readEvents(await post('/api/chat/plan', { ...body, may_ask: mayAsk }, signal), onSteps)

export const runPlan = async (planUid: string, steps: PlanStep[], signal: AbortSignal, onSteps: OnSteps) =>
  readEvents(await post('/api/chat/plan/run', { plan_uid: planUid, steps: steps.map(({ cost, ...step }) => step) }, signal), onSteps)

export const cancelPlan = async (planUid: string): Promise<void> => {
  await post('/api/chat/plan/cancel', { plan_uid: planUid })
}

export const addFromArxiv = async (arxivId: string, libraryUid: string): Promise<{ paper_uid: string }> =>
  (await request('/api/papers/arxiv', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ arxiv_id: arxivId, library_uid: libraryUid }),
  })).json()

export const runTask = async (body: TaskRequest, signal: AbortSignal, onSteps: OnSteps) =>
  readEvents(await post('/api/chat/task', body, signal), onSteps)

export const listFiles = async (libraryUid: string): Promise<FileSummary[]> =>
  (await request(`/api/files?library_uid=${encodeURIComponent(libraryUid)}`)).json()

export const readFile = async (fileUid: string): Promise<ProjectFile> =>
  (await request(`/api/files/${encodeURIComponent(fileUid)}`)).json()

/** The API asks arXiv for the authors, so this can take some seconds. */
export const readBibtex = async (fileUid: string): Promise<string> =>
  (await (await request(`/api/files/${encodeURIComponent(fileUid)}/bibtex`)).json()).bibtex

/** The API reads the answer from the saved chat, so only its place is sent. */
export const saveAnswer = async (chatUid: string, createdAt: string): Promise<ProjectFile> =>
  (await post('/api/files', { chat_uid: chatUid, created_at: createdAt })).json()

export const changeFile = async (file: ProjectFile, change: { title: string; content: string }): Promise<ProjectFile> =>
  (await request(`/api/files/${encodeURIComponent(file.file_uid)}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version: file.version, ...change }),
  })).json()

export const deleteFile = async (fileUid: string): Promise<void> => {
  await request(`/api/files/${encodeURIComponent(fileUid)}`, { method: 'DELETE' })
}

const readFileEvent = (res: Response, onSteps: OnSteps) => readUntil(res, onSteps, (event) => event.type === 'file' ? event.file : null)

export const writeReview = async (body: { library_uid: string; topic: string; paper_uids: string[]; file_uids: string[]; chat_uid: string | null }, signal: AbortSignal, onSteps: OnSteps) =>
  readEvents(await post('/api/files/review', body, signal), onSteps)

/** Asks the AI to change some blocks. The file comes back with a suggestion, and its text is still the same. */
export const suggestChange = async (file: ProjectFile, change: { from: number; to: number; instruction: string }, signal: AbortSignal, onSteps: OnSteps) =>
  readFileEvent(await post(`/api/files/${encodeURIComponent(file.file_uid)}/suggest`, { version: file.version, ...change }, signal), onSteps)

const suggestionPath = (file: ProjectFile, suggestionUid: string) => `/api/files/${encodeURIComponent(file.file_uid)}/suggestion/${encodeURIComponent(suggestionUid)}`

export const acceptSuggestion = async (file: ProjectFile, suggestionUid: string): Promise<ProjectFile> =>
  (await request(`${suggestionPath(file, suggestionUid)}/accept`, { method: 'POST' })).json()

export const refuseSuggestion = async (file: ProjectFile, suggestionUid: string): Promise<ProjectFile> =>
  (await request(suggestionPath(file, suggestionUid), { method: 'DELETE' })).json()

const readEvents = (res: Response, onSteps: OnSteps) =>
  readUntil<ChatMessage | NeedsPapers>(res, onSteps, (event, steps) => {
    if (event.type === 'answer') return { ...event, role: 'assistant', steps }
    return event.type === 'needs_papers' ? event : null
  })

/** Shows the steps as they come in, until `finish` returns a result. */
/** The API sends at least an empty line every 30 seconds. When it dies, the dev server does not close the connection. */
const LONGEST_SILENCE_MS = 75_000

function orSilence<T>(reading: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  const silence = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('The server stopped responding before the answer was finished. Ask again.')), ms)
  })
  return Promise.race([reading, silence]).finally(() => clearTimeout(timer))
}

export async function readUntil<T>(res: Response, onSteps: OnSteps, finish: (event: AgentEvent, steps: AgentStep[]) => T | null, silenceMs = LONGEST_SILENCE_MS): Promise<T> {
  if (!res.body) throw new Error('The agent sent no response.')

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  let steps: AgentStep[] = []
  let buffer = ''
  while (true) {
    const { done, value } = await orSilence(reader.read(), silenceMs).catch((error: unknown) => {
      void reader.cancel().catch(() => {})
      throw error
    })
    if (done) break
    buffer += value
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines.filter(Boolean)) {
      const event: AgentEvent = JSON.parse(line)
      if (event.type === 'error') throw new Error(event.detail)
      const result = finish(event, steps)
      if (result) return result
      if (event.type === 'calls') {
        steps = [...steps, ...event.calls]
      } else if (event.type === 'results') {
        const results = new Map(event.results.map((r) => [r.id, r]))
        steps = steps.map((s) => ({ ...s, ...results.get(s.id) }))
      }
      onSteps(steps)
    }
  }
  throw new Error('The connection closed before the agent finished.')
}
