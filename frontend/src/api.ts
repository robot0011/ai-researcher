import { AgentStep, ChatMessage, ChatSummary, Memory, NeedsPapers, NewNote, PaperTask, PlanStep, Review, ReviewSummary, SavedChat, SubgraphData } from './types.ts'

export interface ChatRequest {
  message: string
  library_uid: string
  paper_uid: string | null
  chat_uid: string | null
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
  | ({ type: 'answer' } & Pick<ChatMessage, 'content' | 'kind' | 'plan' | 'options' | 'missing' | 'chat_uid' | 'citations' | 'subgraph' | 'cost' | 'stopped' | 'created_at'>)
  | NeedsPapers
  | { type: 'review'; review: Review }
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

export const listChats = async (libraryUid: string): Promise<ChatSummary[]> =>
  (await request(`/api/chats?library_uid=${encodeURIComponent(libraryUid)}`)).json()

export const readChat = async (chatUid: string): Promise<SavedChat> =>
  (await request(`/api/chats/${encodeURIComponent(chatUid)}`)).json()

export const deleteChat = async (chatUid: string): Promise<void> => {
  await request(`/api/chats/${encodeURIComponent(chatUid)}`, { method: 'DELETE' })
}

export const readMemory = async (libraryUid: string): Promise<Memory> =>
  (await request(`/api/memory?library_uid=${encodeURIComponent(libraryUid)}`)).json()

export const readMemoryGraph = async (libraryUid: string): Promise<SubgraphData> =>
  (await request(`/api/memory/graph?library_uid=${encodeURIComponent(libraryUid)}`)).json()

export const saveNote = async (libraryUid: string, note: NewNote): Promise<void> => {
  await post('/api/memory/notes', { library_uid: libraryUid, ...note })
}

export const deleteNote = async (noteUid: string): Promise<void> => {
  await request(`/api/memory/notes/${encodeURIComponent(noteUid)}`, { method: 'DELETE' })
}

export const markRead = async (paperUid: string, read: boolean): Promise<void> => {
  await request(`/api/papers/${encodeURIComponent(paperUid)}/read`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ read }),
  })
}

export async function askQuick(body: ChatRequest, signal: AbortSignal): Promise<ChatMessage> {
  return (await post('/api/chat/message', body, signal)).json()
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

export const listReviews = async (libraryUid: string): Promise<ReviewSummary[]> =>
  (await request(`/api/reviews?library_uid=${encodeURIComponent(libraryUid)}`)).json()

export const readReview = async (reviewUid: string): Promise<Review> =>
  (await request(`/api/reviews/${encodeURIComponent(reviewUid)}`)).json()

export const deleteReview = async (reviewUid: string): Promise<void> => {
  await request(`/api/reviews/${encodeURIComponent(reviewUid)}`, { method: 'DELETE' })
}

export const writeReview = async (body: { library_uid: string; topic: string; paper_uids: string[] }, signal: AbortSignal, onSteps: OnSteps) =>
  readUntil(await post('/api/reviews', body, signal), onSteps, (event) => event.type === 'review' ? event.review : null)

const readEvents = (res: Response, onSteps: OnSteps) =>
  readUntil<ChatMessage | NeedsPapers>(res, onSteps, (event, steps) => {
    if (event.type === 'answer') return { ...event, role: 'assistant', steps }
    return event.type === 'needs_papers' ? event : null
  })

/** Shows the steps as they come in, until `finish` returns a result. */
async function readUntil<T>(res: Response, onSteps: OnSteps, finish: (event: AgentEvent, steps: AgentStep[]) => T | null): Promise<T> {
  if (!res.body) throw new Error('The agent sent no response.')

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  let steps: AgentStep[] = []
  let buffer = ''
  while (true) {
    const { done, value } = await reader.read()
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
