import React from 'react'
import { AgentStep } from '../types.ts'
import { modeLabel } from '../tasks.ts'
import { BookOpen, Brain, Combine, GitCompareArrows, PenLine, FileSearch, FileText, Globe, ListChecks, ListTodo, Loader2, MessagesSquare, NotebookPen, Network, Route, Table2, TriangleAlert, Waypoints, Wrench } from 'lucide-react'

const CHOICES: Record<string, (input: string) => string | undefined> = { read_chat: (input) => input, choose_mode: modeLabel }

const TOOLS: Record<string, { label: string; icon: typeof Wrench; unit?: string }> = {
  read_chat: { label: 'Understood as', icon: MessagesSquare },
  choose_mode: { label: 'Auto chose', icon: Route },
  make_plan: { label: 'Planned', icon: ListTodo, unit: 'steps' },
  check_papers: { label: 'Checked every paper for', icon: ListChecks, unit: 'papers' },
  search_each: { label: 'Looked in each paper found for', icon: FileSearch },
  review_sources: { label: 'Checked', icon: ListTodo, unit: 'more searches' },
  search_papers: { label: 'Searched papers', icon: BookOpen },
  read_section: { label: 'Read a section', icon: FileText },
  query_facts: { label: 'Looked up results', icon: Table2 },
  explore_graph: { label: 'Explored graph', icon: Network },
  follow_links: { label: 'Followed links', icon: Waypoints },
  recall_facts: { label: 'Remembered about you', icon: Brain, unit: 'facts' },
  recall_memory: { label: 'Read your notes', icon: NotebookPen, unit: 'saved' },
  read_paper: { label: 'Read', icon: FileText, unit: 'notes' },
  locate_names: { label: 'Looked for', icon: BookOpen, unit: 'names' },
  choose_aspects: { label: 'Chose what to compare', icon: ListChecks, unit: 'aspects' },
  fill_row: { label: 'Compared', icon: GitCompareArrows, unit: 'cells' },
  compare_scores: { label: 'Lined up scores from', icon: Table2, unit: 'scores' },
  combine_notes: { label: 'Combined', icon: Combine, unit: 'points' },
  check_gap: { label: 'Checked if already done:', icon: ListChecks, unit: 'papers' },
  suggest_studies: { label: 'Suggested studies for', icon: PenLine, unit: 'ideas' },
  plan_questions: { label: 'Split into questions', icon: ListTodo, unit: 'questions' },
  read_for_review: { label: 'Read', icon: FileText, unit: 'findings' },
  link_claims: { label: 'Compared', icon: GitCompareArrows, unit: 'relations' },
  write_review: { label: 'Wrote', icon: PenLine, unit: 'themes' },
  edit_text: { label: 'Edited:', icon: PenLine, unit: 'versions' },
  search_web: { label: 'Searched the web', icon: Globe },
  search_arxiv: { label: 'Searched arXiv', icon: Globe },
}

function describeResult(step: AgentStep): string {
  if (step.error) return step.found ? `${step.found} found, but ${step.error}` : step.error
  if (step.found === undefined) return 'working...'
  if (step.found === 0) return step.tool === 'review_sources' ? 'nothing missing' : 'nothing found'
  const unit = TOOLS[step.tool]?.unit
  if (unit) return `${step.found} ${step.found === 1 ? unit.replace(/(?<=search)es$|s$/, '') : unit}`
  return `${step.found} found${step.added === step.found ? '' : `, ${step.added} new`}`
}

export const AgentSteps: React.FC<{ steps: AgentStep[] }> = ({ steps }) => (
  <ol
    aria-label="Agent steps"
    style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '0.75rem' }}
  >
    {steps.map((step) => {
      const tool = TOOLS[step.tool] ?? { label: step.tool, icon: Wrench }
      const running = step.found === undefined && !step.error
      const Icon = step.error ? TriangleAlert : running ? Loader2 : tool.icon
      return (
        <li key={step.id} style={{ display: 'flex', gap: '8px', color: 'var(--text-muted)' }}>
          <Icon
            className={running ? 'spin' : undefined}
            style={{ width: 13, height: 13, flexShrink: 0, marginTop: 2, color: step.error ? 'var(--accent-amber)' : 'var(--accent-cyan)' }}
          />
          <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
            {tool.label}: <span style={{ color: 'var(--text-secondary)' }}>{CHOICES[step.tool]?.(step.input) ?? step.input}</span>
            {!CHOICES[step.tool] && <span style={{ color: 'var(--text-dim)' }}> ({describeResult(step)})</span>}
          </span>
        </li>
      )
    })}
  </ol>
)
