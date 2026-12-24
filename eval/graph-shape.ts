// Measures how well the knowledge graph connects the sample papers. Calls OpenRouter, but needs no database.
//   bun eval/graph-shape.ts           describes the graph the app would make of them
//   bun eval/graph-shape.ts sample 7  also writes 30 findings and 30 relations to check by hand, another 30 for another number
// MAX_COST=0.05 changes how many dollars one run may spend.
// Replies are kept in eval/results/cache, so only a new prompt is paid for.
import { fileURLToPath } from 'node:url'
import { Glob } from 'bun'
import { extractKnowledge } from '../api/src/extract'
import { LLMError, generateText } from '../api/src/llm'
import { type Knowledge, type KnownEntity, type Vocabulary, matchToKnown, placeInLibrary } from '../api/src/ontology'
import { chunkBlocks, readPaper } from '../api/src/pdf'
import { cachedFetch } from './papers'

const MAX_COST = Number(process.env.MAX_COST ?? 0.1)
const PAPERS_AT_ONCE = 4

export interface PaperNames {
  /** What the findings of a paper are about. */
  names: Set<string>
  /** The families and tasks those belong to. */
  broader: Set<string>
}

/** Counts pairs of papers that share a name. A name in more than half of the papers says too little and is left out. */
export function linkedPairs(papers: PaperNames[]): number {
  const all = papers.map((p) => new Set([...p.names, ...p.broader]))
  const tooCommon = (name: string) => all.filter((names) => names.has(name)).length > papers.length / 2
  return all.flatMap((names, i) => all.slice(i + 1).filter((other) => [...names].some((n) => other.has(n) && !tooCommon(n)))).length
}

export function namesOf({ findings, relations }: Knowledge): PaperNames {
  const names = new Set(findings.flatMap((f) => [...(f.subject ? [f.subject] : []), ...f.comparedWith, ...f.datasets]))
  const broader = relations.filter((r) => (r.type === 'IS_A' || r.type === 'SOLVES') && names.has(r.source)).map((r) => r.target)
  return { names, broader: new Set(broader) }
}

const count = <T>(items: T[], matches: (item: T) => boolean) => items.filter(matches).length

function describeGraph(papers: Knowledge[]) {
  const findings = papers.flatMap((p) => p.findings)
  const measured = findings.filter((f) => f.metrics.length > 0)
  const inPapers = new Map<string, number>()
  const kinds = new Map<string, Set<string>>()
  for (const { key, kind } of papers.flatMap((p) => p.entities)) {
    inPapers.set(key, (inPapers.get(key) ?? 0) + 1)
    kinds.set(key, (kinds.get(key) ?? new Set()).add(kind))
  }
  const relations: Record<string, number> = {}
  for (const { type } of papers.flatMap((p) => p.relations)) relations[type] = (relations[type] ?? 0) + 1
  return {
    'pairs of papers linked': linkedPairs(papers.map(namesOf)),
    'pairs linked without families and tasks': linkedPairs(papers.map((p) => ({ names: namesOf(p).names, broader: new Set() }))),
    names: inPapers.size,
    'names in several papers': count([...inPapers.values()], (n) => n > 1),
    'names that papers give different kinds': count([...kinds.values()], (k) => k.size > 1),
    findings: findings.length,
    'findings without a subject': count(findings, (f) => !f.subject),
    'findings with a metric': measured.length,
    'findings with a metric but no dataset': count(measured, (f) => f.datasets.length === 0),
    'passages with a finding': new Set(findings.map((f) => f.evidence.uid)).size,
    relations,
  }
}

/** Picks the same items every time, so a check by hand can be repeated. */
function pickRandom<T>(items: T[], amount: number, start: number): T[] {
  const rest = [...items]
  let seed = start
  return Array.from({ length: Math.min(amount, rest.length) }, () => {
    seed = (seed * 16807) % 2147483647
    return rest.splice(seed % rest.length, 1)[0] as T
  })
}

/** Does in memory what the app does in Neo4j. */
function addToKnown(known: KnownEntity[], { graph, merges }: ReturnType<typeof matchToKnown>): KnownEntity[] {
  const all = new Map(known.map((e) => [e.key, e]))
  const add = (key: string, names: string[], family: boolean) => {
    const old = all.get(key)
    all.set(key, { key, names: [...new Set([...(old?.names ?? []), ...names])], family: family || !!old?.family })
  }
  for (const { from, to } of merges) {
    const old = all.get(from)
    if (old) add(to, old.names, old.family)
    all.delete(from)
  }
  const families = new Set(graph.relations.filter((r) => r.type === 'IS_A').map((r) => r.target))
  for (const { key, names } of graph.entities) add(key, names, families.has(key))
  return [...all.values()]
}

async function measure(sample: number | null) {
  const inFolder = (path: string) => fileURLToPath(new URL(path, import.meta.url))
  const files = [...new Glob('*.pdf').scanSync(inFolder('../sample_papers'))].sort()
  const realFetch = globalThis.fetch
  const cache = cachedFetch(async (input, init) => {
    if (cache.spent() >= MAX_COST) throw new Error(`Stopped, because $${MAX_COST} is spent.`)
    return realFetch(input, init)
  }, inFolder('results/cache'))
  globalThis.fetch = Object.assign(cache.fetch, { preconnect: realFetch.preconnect })

  const read: { file: string; title: string; graph: Knowledge }[] = []
  const failed: string[] = []
  await Promise.all(Array.from({ length: PAPERS_AT_ONCE }, async () => {
    for (let file = files.shift(); file; file = files.shift()) {
      const { title, blocks } = await readPaper(await Bun.file(`${inFolder('../sample_papers')}/${file}`).bytes())
      const passages = chunkBlocks(blocks).map((c) => ({ uid: `${file}_c${c.index}`, page: c.page, section: c.section, text: c.text }))
      try {
        read.push({ file, title, graph: await extractKnowledge(title, passages) })
      } catch (error) {
        if (!(error instanceof LLMError)) throw error
        failed.push(`${file}: ${error.message}`)
      }
    }
  }))
  read.sort((a, b) => a.file.localeCompare(b.file))
  // One paper after another, as they would be uploaded.
  const graphs: Knowledge[] = []
  let known: KnownEntity[] = []
  let vocabulary: Vocabulary = { families: [], tasks: [] }
  for (const { title, graph } of read) {
    const placed = await placeInLibrary(title, graph, vocabulary, (system, user) => generateText('place-in-library', system, user, { json: true, think: true }))
    vocabulary = placed.vocabulary
    const matched = matchToKnown(placed.graph, known)
    for (const { from, to } of matched.merges) console.log(`Joined ${from} with ${to}`)
    graphs.push(matched.graph)
    known = addToKnown(known, matched)
  }

  console.log(`${read.length} papers, ${(read.length * (read.length - 1)) / 2} pairs, $${cache.spent().toFixed(4)} paid`)
  if (failed.length > 0) console.log('FAILED:', failed)
  console.log(describeGraph(graphs))

  console.log(vocabulary)

  const papers = graphs.map((graph, i) => ({ title: read[i]?.title, ...graph }))
  await Bun.write(inFolder('results/graph.json'), JSON.stringify(papers, null, 1))
  if (sample !== null) {
    const findings = papers.flatMap(({ title, findings }) => findings.map((f) => ({ title, ...f })))
    const relations = papers.flatMap(({ title, relations }) =>
      relations.filter((r) => r.type === 'IS_A' || r.type === 'SOLVES').map((r) => ({ title, ...r })))
    await Bun.write(inFolder('results/graph-sample.json'),
      JSON.stringify({ findings: pickRandom(findings, 30, sample), relations: pickRandom(relations, 30, sample) }, null, 1))
  }
}

if (import.meta.main) await measure(process.argv[2] === 'sample' ? Number(process.argv[3] ?? 7) : null)
