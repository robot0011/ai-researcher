// Measures how well the knowledge graph connects the sample papers. Calls OpenRouter, but needs no database.
//   bun eval/graph-shape.ts           compares the graph of the app with the semantic model
//   bun eval/graph-shape.ts sample 7  also writes 30 findings and 30 relations to check by hand, another 30 for another number
// MAX_COST=0.05 changes how many dollars one run may spend.
// Replies are kept in eval/results/cache, so only a new prompt is paid for.
import { fileURLToPath } from 'node:url'
import { Glob } from 'bun'
import { type Passage, extractGraph } from '../api/src/extract'
import { LLMError, generateText } from '../api/src/llm'
import { type Knowledge, type Vocabulary, buildPrompt, checkFindings, parseKnowledge, placeInLibrary, resolveNames } from '../api/src/ontology'
import { chunkBlocks, readPaper } from '../api/src/pdf'
import { cachedFetch } from './papers'

const MAX_COST = Number(process.env.MAX_COST ?? 0.1)
const PASSAGES_PER_REQUEST = 40
const PAPERS_AT_ONCE = 4
const FINDINGS_PER_CHECK = 10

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

async function extractKnowledge(title: string, passages: Passage[]): Promise<Knowledge> {
  const batches: Passage[][] = []
  for (let i = 0; i < passages.length; i += PASSAGES_PER_REQUEST) batches.push(passages.slice(i, i + PASSAGES_PER_REQUEST))
  const parts = await Promise.all(batches.map(async (batch) => {
    const numbered = batch.map((p, i) => `[${i + 1}] ${p.text}`).join('\n\n')
    return parseKnowledge(await generateText('extract-knowledge', buildPrompt(), `Title: ${title}\n\n${numbered}`, { json: true }), batch)
  }))
  return {
    entities: parts.flatMap((p) => p.entities),
    relations: parts.flatMap((p) => p.relations),
    findings: parts.flatMap((p) => p.findings),
  }
}

async function checkAll(title: string, graph: Knowledge): Promise<Knowledge> {
  const batches: Knowledge['findings'][] = []
  for (let i = 0; i < graph.findings.length; i += FINDINGS_PER_CHECK) batches.push(graph.findings.slice(i, i + FINDINGS_PER_CHECK))
  const parts = await Promise.all(batches.map((findings) =>
    checkFindings(title, { ...graph, findings }, (system, user) => generateText('check-findings', system, user, { json: true }))))
  return {
    entities: parts.flatMap((p) => p.entities),
    relations: parts.flatMap((p) => p.relations),
    findings: parts.flatMap((p) => p.findings),
  }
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

async function measure(sample: number | null) {
  const inFolder = (path: string) => fileURLToPath(new URL(path, import.meta.url))
  const files = [...new Glob('*.pdf').scanSync(inFolder('../sample_papers'))].sort()
  const realFetch = globalThis.fetch
  const cache = cachedFetch(async (input, init) => {
    if (cache.spent() >= MAX_COST) throw new Error(`Stopped, because $${MAX_COST} is spent.`)
    return realFetch(input, init)
  }, inFolder('results/cache'))
  globalThis.fetch = Object.assign(cache.fetch, { preconnect: realFetch.preconnect })

  const read: { file: string; title: string; old: PaperNames; extracted: number; graph: Knowledge }[] = []
  const failed: string[] = []
  await Promise.all(Array.from({ length: PAPERS_AT_ONCE }, async () => {
    for (let file = files.shift(); file; file = files.shift()) {
      const { title, blocks } = await readPaper(await Bun.file(`${inFolder('../sample_papers')}/${file}`).bytes())
      const passages = chunkBlocks(blocks).map((c) => ({ uid: `${file}_c${c.index}`, page: c.page, text: c.text }))
      try {
        const old = await extractGraph(passages)
        const names = new Set(old.findings.flatMap((f) => [...f.concepts, ...f.datasets.map((d) => d.key)]))
        const extracted = await extractKnowledge(title, passages)
        read.push({ file, title, old: { names, broader: new Set() }, extracted: extracted.findings.length, graph: await checkAll(title, extracted) })
      } catch (error) {
        if (!(error instanceof LLMError)) throw error
        failed.push(`${file}: ${error.message}`)
      }
    }
  }))
  read.sort((a, b) => a.file.localeCompare(b.file))
  const graphs = resolveNames(read.map((p) => p.graph))
  // One paper after another, as they would be uploaded.
  let vocabulary: Vocabulary = { families: [], tasks: [] }
  for (const [i, graph] of graphs.entries()) {
    const placed = await placeInLibrary(read[i]?.title ?? '', graph, vocabulary, (system, user) =>
      generateText('place-in-library', system, user, { json: true, think: true }))
    graphs[i] = placed.graph
    vocabulary = placed.vocabulary
  }

  console.log(`${read.length} papers, ${(read.length * (read.length - 1)) / 2} pairs, $${cache.spent().toFixed(4)} paid`)
  if (failed.length > 0) console.log('FAILED:', failed)
  console.log('Findings before the check:', read.reduce((sum, p) => sum + p.extracted, 0))
  console.log('Pairs of papers linked by the graph of the app:', linkedPairs(read.map((p) => p.old)))
  console.log('With the semantic model:', describeGraph(graphs))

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
