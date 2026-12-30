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
  status: 'pending' | 'processing' | 'indexed' | 'failed'
  error_message?: string | null
  /** When the user marked the paper as read. */
  read_at?: string | null
  created_at: string
}

export type str = string

/** What the user saved in a library, and the facts that the app read out of their messages and notes. */
export interface Memory {
  notes: { note_uid: string; text: string; question: string | null; paper_uids: string[]; created_at: string }[]
  read: string[]
  facts: MemoryFact[]
  /** Why the last message could not be read for the memory. */
  problem: string | null
}

export interface MemoryFact {
  fact_uid: string
  text: string
  subject: string
  relation: string
  object: string
  chat_uid: string | null
  from_note: boolean
  valid_at: string
  /** When a newer fact replaced this one. */
  invalid_at: string | null
}

export interface NewNote {
  text: string
  question: string | null
  paper_uids: string[]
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

/** What the user can start with chosen papers. Each result is kept as a file. */
export type Tool = PaperTask | 'review' | 'proposal'

/** What a tool form holds. */
export interface ToolForm {
  tool: Tool
  text: string
  paper_uids: string[]
  /** Saved comparisons and gaps that go into a review, or the file with the gap that a research plan starts from. */
  file_uids: string[]
}

export type ChatMode = 'auto' | 'agent' | 'plan' | 'literature' | Tool

/** Auto chose a task, but the user has to pick the papers. */
export interface NeedsPapers {
  type: 'needs_papers'
  task: Tool
  paper_uids: string[]
  /** Only for a review: what it should be about. */
  topic?: string
}

export interface PlanStep {
  id: string
  do: 'search' | 'check_all' | 'search_each' | 'web'
  query: string
  paper_uid: string | null
  /** The step whose papers this one opens. */
  from: string | null
  cost?: number
}

export interface Plan {
  uid: string
  status: 'waiting' | 'running' | 'done' | 'cancelled'
  steps: PlanStep[]
  base_cost: number
}

export type ProposalPart = 'question' | 'hypothesis' | 'method' | 'evaluation' | 'limits'

/** A research plan that is being made by answering questions. The finished plan is a file. */
export interface Proposal {
  uid: string
  status: 'open' | 'done'
  idea: string
  from_gap: boolean
  /** A text of null: the user does not know it yet. */
  answers: Partial<Record<ProposalPart, { text: string | null; from: 'user' | 'ai'; sources: number[] }>>
  /** `tested` holds experiments that already tested a question. Null: it could not be checked. */
  suggestions: Partial<Record<ProposalPart, { text: string; sources: number[]; tested?: { text: string; source: number }[] | null }[]>>
}

/** What a paper really tested. */
export interface Experiment {
  paper_uid: string
  title: string
  chunk_uid: string
  page_number: number
  method: string
  dataset: string
  baselines: string[]
  /** A value of null: the score was not found in the passage. */
  metrics: { name: string; value: string | null }[]
  quote: string
}

export interface Experiments {
  experiments: Experiment[]
  /** Papers that are still to be read. */
  waiting: number
  failed: { paper_uid: string; title: string; error: string | null }[]
}

export interface ChatMessage {
  id?: number
  role: 'user' | 'assistant'
  content: string
  /** Suggested papers, a reply to a greeting, an explanation from the web, a plan to approve, or a question back, instead of an answer from the library. */
  kind?: 'literature' | 'chat' | 'web' | 'plan' | 'clarify' | 'review' | 'proposal'
  /** Only on an answer of Compare or Gaps. */
  task?: PaperTask
  /** The file that keeps this answer. Missing on answers from before files were kept at once. */
  file_uid?: string | null
  plan?: Plan
  proposal?: Proposal
  /** Only with `clarify`: what the question can mean. */
  options?: string[]
  /** The library does not answer this question. */
  missing?: boolean
  citations?: Citation[]
  steps?: AgentStep[]
  cost?: number
  stopped?: 'rounds' | 'cost' | null
  /** When this answer was first written, if it was not written for this question. */
  remembered_at?: string
  /** The saved chat this answer belongs to. Only on a fresh answer. */
  chat_uid?: string | null
  created_at: string
}

export interface ReviewClaim {
  id: number
  paper_uid: string
  /** The number of the question it answers, from 1. */
  question: number
  text: string
  conditions: string | null
  quote: string
  /** The number of its citation. */
  source: number
}

export interface ReviewLink {
  from: number
  to: number
  /** "conditions": the results differ, and so do the model, data or set-up. */
  kind: 'supports' | 'contradicts' | 'conditions'
  why: string
}

interface ReviewedPaper {
  paper_uid: string
  title: string
}

export interface FileSummary {
  file_uid: string
  /** `answer` is an answer of the chat that the user saved. */
  kind: Tool | 'answer'
  title: string
  updated_at: string
}

/** Something the user keeps of a project and can change. */
export interface ProjectFile extends FileSummary {
  library_uid: string
  content: string
  /** The parts of the text. `by_hand` marks a part that the app did not check. */
  blocks: { text: string; by_hand: boolean }[]
  citations: Citation[]
  /** Only for a literature review: the findings behind the text. */
  review: ReviewEvidence | null
  /** An edit by the AI that waits for the user. */
  suggestion: FileSuggestion | null
  version: number
  created_at: string
}

export type Provider = 'general' | 'chat'

export interface ProviderSettings {
  url: string
  model: string
  has_key: boolean
  /** The last four characters. The key itself stays on the server. */
  key_end: string | null
  /** Where these come from. The chat follows the general provider if nobody set it. */
  from: 'app' | 'env' | 'general'
}

export interface ModelSettings {
  general: ProviderSettings
  chat: ProviderSettings
  embedding_model: string
  rerank_model: string
}

export interface FileSuggestion {
  uid: string
  /** The first and the last block it replaces. */
  from: number
  to: number
  instruction: string
  before: string
  after: string
  /** The sources of the file and those the new text adds. */
  citations: Citation[]
  cost: number
}

export interface ReviewEvidence {
  questions: string[]
  themes: { title: string; claims: number[] }[]
  claims: ReviewClaim[]
  links: ReviewLink[]
  papers: ReviewedPaper[]
  /** Papers without a result on the topic. */
  silent: ReviewedPaper[]
  failed: ReviewedPaper[]
  /** What was left out because a check failed. */
  dropped: { claims: number; links: number; sentences: number }
  cost: number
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
