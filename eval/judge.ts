// Scores recorded answers with the grades of the `grader` agent in Claude Code (.claude/agents/grader.md). Calls no model itself.
//   bun eval/judge.ts prepare [mode...]   writes the ungraded answers to eval/results/grading/part-N.md
//   bun eval/judge.ts [mode...]           reads the grades and prints the scores
import { type Chunk, type Question, factsOf, holds } from './score'

export type Verdict = 'correct' | 'partial' | 'wrong'
/** `agent without graph` is only in results from before the knowledge graph was removed. There, `agent` had the graph. */
export type Mode = 'quick' | 'quick that splits' | 'quick with 10 passages' | 'quick with 20 passages' | 'agent' | 'agent without graph'

/** One tool call of the agent. Times are seconds since the question was asked. */
export interface Step {
  tool: string
  input: string
  start: number
  end: number
  found: number
  added: number
  error?: string
}

export interface Answer {
  key: string
  id: string
  mode: Mode
  content: string
  sources: Chunk[]
  cost: number
  seconds: number
  steps?: Step[]
  error?: string
}
export type Judged = Answer & { verdict: Verdict | 'failed'; reason: string; cites: boolean | null }

const VERDICTS: Verdict[] = ['correct', 'partial', 'wrong']

export interface Grade {
  verdict: Verdict
  reason: string
}

/** Holds the reference too, so a grade is not reused after the question changes. */
export const gradeId = (question: Question, content: string) =>
  `${question.id}|${Bun.hash([question.question, question.answer, content].join('\n')).toString(36)}`

const PART_SIZE = 60

/** Splits the ungraded answers into files for the grader. Equal answers are graded once, and the mode is left out. */
export function makeParts(questions: Question[], answers: Answer[], known: Record<string, Grade>) {
  const parts: { ids: string[]; text: string }[] = []
  for (const question of questions) {
    const contents = new Map(
      answers.filter((a) => a.id === question.id && !a.error).map((a) => [gradeId(question, a.content), a.content]),
    )
    const open = [...contents].filter(([id]) => !known[id]).sort(([a], [b]) => (a < b ? -1 : 1))
    if (open.length === 0) continue
    if (parts.length === 0 || parts.at(-1)!.ids.length + open.length > PART_SIZE) parts.push({ ids: [], text: '' })
    const part = parts.at(-1)!
    part.text += `# question\n${question.question}\n\nReference: ${question.answer}\n\n`
    for (const [id, content] of open) {
      const number = part.ids.push(id)
      part.text += `<answer ${number}>\n${content}\n</answer ${number}>\n\n`
    }
  }
  return parts
}

export function parseGrades(text: string, numbers: number[]): Map<number, Grade> {
  const grades = new Map<number, Grade>()
  for (const line of text.split(/\r?\n/).filter((l) => l.trim())) {
    const [, digits, verdict, reason] = line.trim().match(/^(\d+)\s+(\S+)\s*(.*)$/) ?? []
    const number = Number(digits)
    if (!VERDICTS.includes(verdict as Verdict)) throw new Error(`This is not a grade: ${line}`)
    if (!numbers.includes(number) || grades.has(number)) throw new Error(`Answer ${number} is unknown or graded twice`)
    grades.set(number, { verdict: verdict as Verdict, reason: reason ?? '' })
  }
  const missing = numbers.filter((n) => !grades.has(n))
  if (missing.length > 0) throw new Error(`No grade for answer ${missing.join(', ')}`)
  return grades
}

/** Whether the cited passages hold the known evidence for every fact the question needs. */
export function citesEvidence(question: Question, cited: Chunk[]): boolean | null {
  if (question.evidence.length === 0) return null
  return factsOf(question).every((fact) => cited.some((c) => fact.some((e) => holds(question, c, e))))
}

export function summarize(rows: Judged[]) {
  return [...Map.groupBy(rows, (r) => r.mode)].map(([mode, all]) => {
    const count = (verdict: Judged['verdict']) => all.filter((r) => r.verdict === verdict).length
    const seconds = all.map((r) => r.seconds).sort((a, b) => a - b)
    return {
      mode,
      answers: all.length,
      correct: count('correct'),
      partial: count('partial'),
      wrong: count('wrong'),
      failed: count('failed'),
      cited: all.filter((r) => r.cites).length,
      citable: all.filter((r) => r.cites !== null).length,
      averageCost: all.reduce((sum, r) => sum + r.cost, 0) / all.length,
      medianSeconds: seconds[Math.floor(seconds.length / 2)] ?? 0,
    }
  })
}

export function agreement(rows: Judged[], human: Record<string, Verdict>) {
  const judged = new Map(rows.map((r) => [r.key, r.verdict]))
  const pairs = Object.entries(human).map(([key, grade]) => {
    const verdict = judged.get(key)
    if (!verdict) throw new Error(`There is no answer called ${key}. Were the answers generated again after grading?`)
    return { key, human: grade, judge: verdict }
  })
  const differences = pairs.filter((p) => p.human !== p.judge)
  return { graded: pairs.length, same: pairs.length - differences.length, differences }
}

if (import.meta.main) {
  const { mkdir, rm } = await import('node:fs/promises')
  const { loadQuestions, questionSet, resultFile } = await import('./questions')
  const preparing = process.argv[2] === 'prepare'
  const modes = process.argv.slice(preparing ? 3 : 2)
  const questions = await loadQuestions()
  const recorded: Answer[] = await resultFile('answers.json').json()
  const answers = recorded.filter((a) => modes.length === 0 || modes.includes(a.mode))
  if (answers.length === 0) throw new Error(`There are no recorded answers for: ${modes.join(', ')}`)

  const folder = `${import.meta.dir}/results/grading`
  const store = Bun.file(`${import.meta.dir}/results/grades.json`)
  const plan = Bun.file(`${folder}/plan.json`)
  const grades: Record<string, Grade> = (await store.exists()) ? await store.json() : {}

  if (preparing) {
    const parts = makeParts(questions, answers, grades)
    await rm(folder, { recursive: true, force: true }) // Old grades would otherwise land on new answers.
    await mkdir(folder, { recursive: true })
    await Promise.all(parts.map((part, i) => Bun.write(`${folder}/part-${i + 1}.md`, part.text)))
    await Bun.write(plan, JSON.stringify(parts.map((part) => part.ids)))
    console.log(`${parts.reduce((sum, p) => sum + p.ids.length, 0)} answers to grade in ${parts.length} parts, in ${folder}`)
    process.exit()
  }

  if (await plan.exists()) {
    const parts: string[][] = await plan.json()
    for (const [i, ids] of parts.entries()) {
      const file = Bun.file(`${folder}/part-${i + 1}.grades.txt`)
      if (!(await file.exists())) throw new Error(`part-${i + 1}.md is not graded yet`)
      for (const [number, grade] of parseGrades(await file.text(), ids.map((_, n) => n + 1))) grades[ids[number - 1]!] = grade
    }
    await Bun.write(store, JSON.stringify(grades, null, 1))
  }

  const rows = answers.map((answer): Judged => {
    const question = questions.find((q) => q.id === answer.id)
    if (!question) throw new Error(`There is no question called ${answer.id}.`)
    const cites = citesEvidence(question, answer.sources)
    if (answer.error) return { ...answer, verdict: 'failed', reason: answer.error, cites }
    const grade = grades[gradeId(question, answer.content)]
    if (!grade) throw new Error(`${answer.key} has no grade. Run: bun eval/judge.ts prepare`)
    return { ...answer, ...grade, cites }
  })
  await Bun.write(resultFile('judged.json'), JSON.stringify(rows, null, 1))

  const groups = { 'all questions': '', 'one fact': 'one- rag- ref- grg-', 'several facts': 'multi- parts-', 'across papers': 'cross-', 'all papers': 'wide-', 'through another paper': 'chain-', 'not in the papers': 'none-' }
  for (const [name, prefixes] of Object.entries(groups)) {
    console.log(`${name} (${questionSet})`)
    const chosen = summarize(rows.filter((r) => prefixes.split(' ').some((p) => r.id.startsWith(p))))
    console.table(chosen.map((s) => ({ ...s, averageCost: s.averageCost.toFixed(5), medianSeconds: s.medianSeconds.toFixed(1) })))
  }
}
