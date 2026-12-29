// Scores answers that list papers by how complete and how right each list is. Calls no model itself.
//   bun eval/lists.ts prepare   writes the answers of both library sizes to eval/results/lists/part-N.md, without the mode
//   bun eval/lists.ts           reads which papers each answer names (part-N.named.txt) and prints the scores
//
// Decided before the first answer (25 December 2026):
// - The main number is the mean F1 of `agent` minus `agent without graph` in the library of 50 papers.
// - The graph counts as better only if the 95% range of that difference is above zero.
// - The library of 20 papers and plain RAG are shown for comparison. (Plain RAG was later left out to save money.)
import type { Answer, Mode } from './judge'

export interface ListKey {
  papers: string[]
  /** Arguable papers. Naming one is neither right nor wrong. */
  optional: string[]
}

export interface Named {
  papers: string[]
  /** How many things the answer names as a match that are no paper of the library. */
  others: number
}

export function scoreList(key: ListKey, named: Named, library: Set<string>) {
  const needed = key.papers.filter((p) => library.has(p))
  const claimed = new Set(named.papers)
  const found = needed.filter((p) => claimed.has(p)).length
  const extra = [...claimed].filter((p) => !needed.includes(p) && !key.optional.includes(p)).length + named.others
  return { found, needed: needed.length, extra, f1: found === 0 ? 0 : (2 * found) / (needed.length + found + extra) }
}

/** Lines such as `12 2210.03629,2303.11366 +1` or `13 none +0`. */
export function parseNamed(text: string, count: number, known: Set<string>): Named[] {
  const named: Named[] = []
  for (const line of text.split(/\r?\n/).filter((l) => l.trim())) {
    const [, digits, list, others] = line.trim().match(/^(\d+) (\S+) \+(\d+)$/) ?? []
    const index = Number(digits) - 1
    if (!list || index < 0 || index >= count) throw new Error(`This line cannot be read: ${line}`)
    if (named[index]) throw new Error(`Answer ${digits} is there twice`)
    const papers = list === 'none' ? [] : [...new Set(list.split(','))]
    const unknown = papers.filter((p) => !known.has(p))
    if (unknown.length > 0) throw new Error(`Unknown paper: ${unknown.join(', ')}`)
    named[index] = { papers, others: Number(others) }
  }
  const missing = Array.from({ length: count }, (_, i) => i + 1).filter((n) => !named[n - 1])
  if (missing.length > 0) throw new Error(`No line for answer ${missing.join(', ')}`)
  return named
}

const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length

/** Averages the repeats of a question first, because they are not independent. The range draws the questions again 10,000 times. */
export function compare(a: Record<string, number[]>, b: Record<string, number[]>) {
  const differences = Object.keys(a).map((id) => mean(a[id]!) - mean(b[id]!))
  let seed = 1
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647
  const draws = Array.from({ length: 10_000 }, () => mean(differences.map(() => differences[Math.floor(random() * differences.length)]!))).sort((x, y) => x - y)
  const near = 1e-9
  return {
    questions: differences.length,
    difference: mean(differences),
    low: draws[250]!,
    high: draws[9749]!,
    wins: differences.filter((d) => d > near).length,
    ties: differences.filter((d) => Math.abs(d) <= near).length,
    losses: differences.filter((d) => d < -near).length,
  }
}

if (import.meta.main) {
  const { mkdir, rm } = await import('node:fs/promises')
  const { loadQuestions } = await import('./questions')
  const { BASE_SIZE, listAnswersFile } = await import('./papers')
  const names: Record<string, string> = await Bun.file(new URL('library-50.json', import.meta.url)).json()
  const ids = Object.keys(names)
  const known = new Set(ids)
  const questions = await loadQuestions('lists')
  const { Glob } = await import('bun')
  const base = new Set([...new Glob('*.pdf').scanSync(`${import.meta.dir}/../sample_papers`)].map((f) => f.split('_')[0]!))
  const runs: { size: number; library: Set<string>; answers: Answer[] }[] = []
  for (const [size, library] of [[BASE_SIZE, base], [ids.length, known]] as const) {
    const file = listAnswersFile(size)
    if (await file.exists()) runs.push({ size, library, answers: await file.json() })
  }

  // Equal answers to one question are read once, in an order that says nothing about the mode or the library.
  const keyOf = (a: Answer) => `${a.id}|${Bun.hash(a.content).toString(36)}`
  const folder = `${import.meta.dir}/results/lists`
  const contents = new Map(runs.flatMap((r) => r.answers.filter((a) => !a.error).map((a) => [keyOf(a), a] as const)))
  const PART_SIZE = 45
  const sorted = [...contents.keys()].sort()
  const parts = Array.from({ length: Math.ceil(sorted.length / PART_SIZE) }, (_, i) => sorted.slice(i * PART_SIZE, (i + 1) * PART_SIZE))

  if (process.argv[2] === 'prepare') {
    await rm(folder, { recursive: true, force: true })
    await mkdir(folder, { recursive: true })
    const papers = ids.map((id) => `${id} = ${names[id]}`).join('\n')
    for (const [i, part] of parts.entries()) {
      let last = ''
      const text = part.map((key, n) => {
        const answer = contents.get(key)!
        const heading = answer.id === last ? '' : `# question\n${questions.find((q) => q.id === answer.id)!.question}\n\n`
        last = answer.id
        return `${heading}<answer ${n + 1}>\n${answer.content}\n</answer ${n + 1}>\n`
      })
      await Bun.write(`${folder}/part-${i + 1}.md`, `# papers\n${papers}\n\n${text.join('\n')}`)
    }
    console.log(`${sorted.length} answers in ${parts.length} parts, in ${folder}`)
    process.exit()
  }

  const named = new Map<string, Named>()
  for (const [i, part] of parts.entries()) {
    const lines = parseNamed(await Bun.file(`${folder}/part-${i + 1}.named.txt`).text(), part.length, known)
    for (const [n, key] of part.entries()) named.set(key, lines[n]!)
  }
  const rows = runs.flatMap(({ size, library, answers }) => answers.flatMap((answer) => {
    const question = questions.find((q) => q.id === answer.id)!
    if (!question.papers!.some((p) => library.has(p))) return []
    const score = scoreList({ papers: question.papers!, optional: question.optional! }, answer.error ? { papers: [], others: 0 } : named.get(keyOf(answer))!, library)
    return [{ size, mode: answer.mode, id: answer.id, cost: answer.cost, failed: !!answer.error, opened: answer.steps?.some((s) => /facts|graph|links/.test(s.tool)) ?? false, ...score }]
  }))
  await Bun.write(`${folder}/scores.json`, JSON.stringify(rows, null, 1))

  for (const { size } of runs) {
    const of = (mode: Mode) => rows.filter((r) => r.size === size && r.mode === mode)
    const byQuestion = (mode: Mode) => Object.fromEntries([...Map.groupBy(of(mode), (r) => r.id)].map(([id, all]) => [id, all.map((r) => r.f1)]))
    console.log(`\n${size} papers`)
    console.table((['quick', 'agent without graph', 'agent'] as Mode[]).filter((m) => of(m).length > 0).map((mode) => {
      const all = of(mode)
      const sum = (pick: (r: (typeof all)[number]) => number) => all.reduce((total, r) => total + pick(r), 0)
      return {
        mode, answers: all.length, failed: all.filter((r) => r.failed).length,
        F1: mean(Object.values(byQuestion(mode)).map(mean)).toFixed(3),
        'papers found': `${((100 * sum((r) => r.found)) / sum((r) => r.needed)).toFixed(0)}%`,
        'wrong per answer': (sum((r) => r.extra) / all.length).toFixed(2),
        'complete lists': all.filter((r) => r.found === r.needed && r.extra === 0).length,
        'used graph': all.filter((r) => r.opened).length,
        cost: (sum((r) => r.cost) / all.length).toFixed(5),
      }
    }))
    if (of('agent').length > 0 && of('agent without graph').length > 0) console.log('graph minus no graph:', compare(byQuestion('agent'), byQuestion('agent without graph')))
  }
}
