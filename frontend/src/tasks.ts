import type { AgentStep, ChatMode, ProjectFile, Tool, ToolForm } from './types.ts'

interface TaskInfo {
  /** The same limits as in `api/src/paper-tasks.ts` and `review.ts`, which have the last word. */
  min: number
  max: number
  label: string
  /** The name of the text field. */
  field: string
  /** Sent with the names of the papers when the user types nothing. */
  request: string
  placeholder: string
  title: string
  intro: string
}

export const TASKS: Record<Tool, TaskInfo> = {
  compare: { min: 2, max: 5, label: 'Compare', field: 'What to compare (optional when you pick papers)', request: 'Compare', placeholder: 'Such as "CRAG and Self-RAG"',
    title: 'Compare methods or papers', intro: 'Name two to five methods, models or ideas, or pick papers below. You get one table, and every cell shows where it comes from.' },
  gaps: { min: 1, max: 20, label: 'Gaps', field: 'Topic (optional)', request: 'Find research gaps in', placeholder: 'Such as "evaluation of long answers"',
    title: 'Find what is still missing', intro: 'Pick the papers to read. You get the gaps their authors admit, what other papers in this project already did about them, and ideas for what to study next.' },
  proposal: { min: 0, max: 0, label: 'Research plan', field: 'Your own idea', request: '', placeholder: 'Such as "Can a small model decide when to search?"',
    title: 'Plan your own research', intro: 'Start from a gap or your own idea. The chat asks five short questions with suggestions from your papers, and then writes the plan.' },
  review: { min: 2, max: 20, label: 'Review', field: 'Topic', request: '', placeholder: 'Such as "When does retrieval make answers worse?"',
    title: 'Write a literature review', intro: 'Name a topic. You get a draft that groups what the papers say about it, and every claim leads to a page. Every paper is read twice, so 20 papers take several minutes.' },
}

/** The modes of the chat itself. The tools have their own form. */
export const MODES: { id: Exclude<ChatMode, Tool>; label: string; hint: string }[] = [
  { id: 'auto', label: 'Auto', hint: 'Reads your question and chooses how to answer it. Opens a tool when that fits better.' },
  { id: 'agent', label: 'Agent', hint: 'Searches your papers until it has every fact, then answers.' },
  { id: 'plan', label: 'Plan', hint: 'Writes a plan first, then runs it. Can check every paper and search the web. Asks you before anything big.' },
  { id: 'literature', label: 'Find papers', hint: 'Suggests papers on arXiv that you can add to the project.' },
]

// Only Auto chooses to chat, and saved chats still name Quick, which the agent replaced.
const WITHOUT_BUTTON: Record<string, string> = { chat: 'Chat', quick: 'Quick' }

export const modeLabel = (mode: string) => WITHOUT_BUTTON[mode] ?? TASKS[mode as Tool]?.label ?? MODES.find((m) => m.id === mode)?.label ?? mode

/** The mode that Auto chose last, because Chat can hand over a question, and whether a plan was used. Null when there is nothing to tell. */
export function answeredBy(steps: AgentStep[]): string | null {
  const step = steps.filter((s) => s.tool === 'choose_mode').at(-1)
  const planned = steps.some((s) => s.tool === 'make_plan')
  if (step) return `Auto chose ${modeLabel(step.input)}${planned ? ', then Plan' : ''}`
  return planned ? 'Used a plan' : null
}

export const FILE_KINDS: Record<ProjectFile['kind'], string> = { compare: 'Comparison', gaps: 'Research gaps', review: 'Literature review', proposal: 'Research plan', answer: 'Answer' }

/** The open gaps in a file of Gaps, without those that were edited by hand. The API accepts only words that are in the file. */
export function openGaps(file: Pick<ProjectFile, 'blocks'>): string[] {
  let heading = ''
  return file.blocks.flatMap(({ text, by_hand }) => {
    if (text.startsWith('#')) heading = text
    const gap = /^\d+\. (\*\*.+?)(?: · \d+ papers)?$/m.exec(text)?.[1]
    return heading === '### Still open' && !by_hand && gap ? [gap] : []
  })
}

/** A gap as plain words, without bold and source numbers. */
export const plainGap = (gap: string) => gap.replace(/\*\*|\s*\[[\d, ]+\]/g, '').trim()

/** What keeps the task from starting, or null. */
export const taskProblem = (task: Tool, count: number, text: string) =>
  task === 'proposal' ? (text.trim() ? null : 'Pick a gap or write your idea') :
  task === 'review' && !text.trim() ? countProblem(TASKS.review, count) ?? 'Name the topic' :
  // The question itself can name what to compare.
  task === 'compare' && count === 0 ? (text.trim() ? null : 'Name what to compare, or pick 2 to 5 papers') : countProblem(TASKS[task], count)

export function countProblem({ min, max }: { min: number; max: number }, count: number): string | null {
  if (count < min) return `Pick at least ${min} paper${min === 1 ? '' : 's'}`
  if (count > max) return `Pick at most ${max} papers (${count} picked)`
  return null
}

/** The request of a form without text. It becomes the name of the file, so it names the papers. */
export function defaultRequest(tool: Tool, titles: string[]): string {
  const names = titles.map((t) => t.split(':')[0]?.trim())
  const shown = names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} more papers`] : names
  return `${TASKS[tool].request} ${shown.join(', ').replace(/, (?=[^,]*$)/, ' and ')}`
}

/** Opens a tool with what was already filled in, as far as it fits. */
export function openTool(form: ToolForm, tool: Tool, allPapers: string[]): ToolForm {
  const { max } = TASKS[tool]
  const kept = form.paper_uids.length > max ? [] : form.paper_uids
  // A review is about the whole project, if it is small enough.
  const paper_uids = tool === 'review' && kept.length === 0 && allPapers.length <= max ? allPapers : kept
  // The text of a research plan can be a gap from a file, which says nothing to another tool.
  const isOther = form.tool !== tool && [form.tool, tool].includes('proposal')
  return { ...form, tool, paper_uids, ...(isOther && { text: '', file_uids: [] }) }
}
