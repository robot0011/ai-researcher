export interface Library {
  id: number
  library_uid: string
  name: string
  description: string
  paper_count: number
  created_at: string
}

export interface Paper {
  id: number
  paper_uid: str
  library_uid: string
  title: string
  authors: string
  abstract: string
  year?: number
  doi?: string
  total_pages: number
  total_chunks: number
  total_entities: number
  status: 'pending' | 'processing' | 'indexed' | 'failed'
  error_message?: string | null
  created_at: string
}

export type str = string

export interface GraphNode {
  id: string
  label: string
  properties: Record<string, any>
  x?: number
  y?: number
  vx?: number
  vy?: number
}

export interface GraphEdge {
  source: string
  target: string
  type: string
}

export interface SubgraphData {
  nodes: GraphNode[]
  edges: GraphEdge[]
}

export interface Citation {
  number: number
  chunk_uid: string
  paper_uid?: string
  /** Missing in chats saved before titles were stored. */
  title?: string
  text: string
  page_number?: number
  section?: string | null
  score?: number
  url?: string
  /** Why a paper on arXiv was suggested. */
  reason?: string
  via?: string[]
}

export interface AgentStep {
  id: string
  tool: string
  input: string
  found?: number
  added?: number
  error?: string
}

export type PaperTask = 'compare' | 'gaps'

/** Only the button under an answer starts `literature`, so it is not a mode to choose. */
export type RunningMode = ChatMode | 'literature'

export type ChatMode = 'auto' | 'quick' | 'agent' | PaperTask

/** Auto chose a task, but the user has to pick the papers. */
export interface NeedsPapers {
  type: 'needs_papers'
  task: PaperTask
  paper_uids: string[]
}

export interface ChatMessage {
  id?: number
  role: 'user' | 'assistant'
  content: string
  /** Suggested papers instead of an answer. */
  kind?: 'literature'
  /** The library does not answer this question. */
  missing?: boolean
  subgraph?: SubgraphData
  citations?: Citation[]
  steps?: AgentStep[]
  cost?: number
  stopped?: 'rounds' | 'cost' | null
  /** The saved chat this answer belongs to. Only on a fresh answer. */
  chat_uid?: string | null
  created_at: string
}

export interface ChatSummary {
  chat_uid: string
  title: string
  updated_at: string
}

export interface SavedChat {
  chat_uid: string
  library_uid: string
  title: string
  messages: ChatMessage[]
}
