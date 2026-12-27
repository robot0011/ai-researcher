import type { AgentStep, ChatMode, PaperTask } from './types.ts'

interface TaskInfo {
  /** The same limits as in `api/src/paper-tasks.ts`, which has the last word. */
  min: number
  max: number
  /** Sent when the user types nothing. */
  request: string
  placeholder: string
  title: string
  intro: string
}

export const TASKS: Record<PaperTask, TaskInfo> = {
  compare: { min: 2, max: 5, request: 'Compare these papers', placeholder: 'What should the comparison focus on? (optional)',
    title: 'Compare papers side by side', intro: 'Pick two to five papers below. You get one table, and every cell shows where it comes from.' },
  gaps: { min: 1, max: 20, request: 'Find research gaps in these papers', placeholder: 'Which topic should the gaps be about? (optional)',
    title: 'Find what is still missing', intro: 'Pick the papers to read. You get the gaps their authors admit, and ideas for what to study next.' },
}

/** The same limits as in `api/src/review.ts`. */
export const REVIEW_PAPERS = { min: 2, max: 20 }

export const MODES: { id: ChatMode; label: string; hint: string }[] = [
  { id: 'auto', label: 'Auto', hint: 'Reads your question and chooses one of the other modes for it.' },
  { id: 'agent', label: 'Agent', hint: 'Searches your papers and the graph until it has every fact, then answers.' },
  { id: 'plan', label: 'Plan', hint: 'Writes a plan first, then runs it. Can check every paper and search the web. Asks you before anything big.' },
  { id: 'compare', label: 'Compare', hint: 'Reads two to five papers and puts them side by side in a table.' },
  { id: 'gaps', label: 'Gaps', hint: 'Collects what the papers admit is missing, and suggests what to study next.' },
  { id: 'literature', label: 'Find papers', hint: 'Suggests papers on arXiv that you can add to the library.' },
]

// Only Auto chooses to chat, and saved chats still name Quick, which the agent replaced.
const WITHOUT_BUTTON: Record<string, string> = { chat: 'Chat', quick: 'Quick' }

export const modeLabel = (mode: string) => WITHOUT_BUTTON[mode] ?? MODES.find((m) => m.id === mode)?.label ?? mode

/** The name of the mode that Auto chose last, because Chat can hand over a question. Null when the user chose it. */
export function autoChoice(steps: AgentStep[]): string | null {
  const step = steps.filter((s) => s.tool === 'choose_mode').at(-1)
  return step ? modeLabel(step.input) : null
}

export const isTask = (mode: ChatMode): mode is PaperTask => mode in TASKS

/** What keeps the task from starting, or null. */
export const taskProblem = (task: PaperTask, count: number) => countProblem(TASKS[task], count)

export function countProblem({ min, max }: { min: number; max: number }, count: number): string | null {
  if (count < min) return `Pick at least ${min} paper${min === 1 ? '' : 's'}`
  if (count > max) return `Pick at most ${max} papers (${count} picked)`
  return null
}
