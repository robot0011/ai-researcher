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
  text: string
  page_number?: number
  score?: number
  url?: string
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

export type ChatMode = 'quick' | 'agent'

export interface ChatMessage {
  id?: number
  role: 'user' | 'assistant'
  content: string
  subgraph?: SubgraphData
  citations?: Citation[]
  steps?: AgentStep[]
  cost?: number
  stopped?: 'rounds' | 'cost' | null
  created_at: string
}
