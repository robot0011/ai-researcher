import { startActiveObservation } from '@langfuse/tracing'
import { z } from 'zod'
import { type AgentTool, ToolFailure } from './agent'
import { searchArxiv } from './arxiv'
import { embed } from './embeddings'
import { type Fact, commonNames, findFindings, findRelatedChunks, queryFacts } from './graph'
import { type SearchScope, type Source, findPassages, listPaperUids, searchChunks } from './search'
import { describeSources } from './tracing'

export const MAX_QUERY = 300
const FINDINGS = 8
const FACTS = 15
const LINKED_PASSAGES = 3
export const FINDINGS_NOTE = 'Findings in these passages:'

// The scope is fixed by the request. The model cannot see or change it, and no tool writes anything.
// Without the graph, the agent has the same limits and only searches text. The evaluation compares the two.
export const createTools = (scope: SearchScope, { graph = true } = {}): AgentTool[] => defineTools(scope, graph).map((tool) => ({
  ...tool,
  run: (args, signal) => startActiveObservation(tool.name, async (observation) => {
    observation.update({ input: args })
    const result = await tool.run(args, signal)
    // A note next to sources holds findings from the papers. Without sources it only suggests names.
    observation.update({ output: result.sources.length > 0 ? describeSources(result.sources) : (result.note ?? 'Nothing found.') })
    return result
  }, { asType: 'tool' }),
}))

/** Passages that the graph links to the ones a search found. */
const followGraph = (vector: number[], matches: Source[], scope: SearchScope): Promise<Source[]> =>
  startActiveObservation('follow-graph', async (retriever) => {
    retriever.update({ input: describeSources(matches) })
    const related = await findRelatedChunks(matches.map((m) => m.uid), await listPaperUids(scope), LINKED_PASSAGES)
    const via = new Map(related.map((r) => [r.uid, r.via]))
    const found = related.length > 0 ? await searchChunks(vector, { chunkUids: [...via.keys()] }) : []
    const linked = found.map((s) => ({ ...s, via: via.get(s.uid) }))
    retriever.update({ output: describeSources(linked).map((s, i) => ({ ...s, via: linked[i]?.via })) })
    return linked
  }, { asType: 'retriever' })

const name = (what: string) => z.string().trim().min(2).max(80).nullish().describe(what)

function describeFact({ claim, subject, comparedWith, datasets, metrics, paper, page }: Fact): string {
  const about = [subject, comparedWith.length > 0 && `compared with ${comparedWith.join(', ')}`, datasets.length > 0 && `on ${datasets.join(', ')}`].filter(Boolean).join(' ')
  return `- ${claim} [${[about, ...metrics].filter(Boolean).join('; ')}] (${paper}, page ${page})`
}

function defineTools(scope: SearchScope, graph: boolean): AgentTool[] {
  /** The passages behind the facts, and the facts themselves as a note. */
  async function showFacts(facts: Fact[], query: string) {
    const uids = [...new Set(facts.map((f) => f.chunkUid))]
    const [vector] = (await embed([query])) as [number[]]
    const passages = await searchChunks(vector, { ...scope, chunkUids: uids }, uids.length)
    return {
      sources: passages.map(({ uid, ...s }) => ({ id: uid, ...s, via: [query] })),
      note: `${FINDINGS_NOTE}\n${facts.map(describeFact).join('\n')}`,
    }
  }
  const suggestNames = async (problem: string) => {
    const names = (await commonNames(await listPaperUids(scope))).join(', ')
    return { sources: [], note: names ? `${problem} Names in the graph: ${names}` : undefined }
  }

  const graphTools: AgentTool[] = [
    {
      name: 'query_facts',
      description:
        'Look up results that papers report, across the whole library, by method, comparison, dataset or metric. Best for "which method is best on X", "how does A compare with B" and "do the papers agree". Give one or more names; every name must match. Numbers from different papers may come from different set-ups.',
      schema: z.object({
        subject: name('A method or model, such as Self-RAG, or a family, such as retrieval-augmented generation'),
        compared_with: name('What it was compared with'),
        dataset: name('A dataset or benchmark, such as HotpotQA'),
        metric: name('A metric, such as accuracy'),
      }).refine((query) => Object.values(query).some(Boolean), 'Give at least one name.'),
      async run(query) {
        const { facts, unknown } = await queryFacts(query, await listPaperUids(scope), FACTS)
        if (facts.length > 0) return showFacts(facts, Object.values(query).filter(Boolean).join(', '))
        return suggestNames(unknown.length > 0 ? `Nothing in the graph is called ${unknown.map((n) => `"${n}"`).join(' or ')}.` : 'No finding matches all of these together. Try fewer names.')
      },
    },
    {
      name: 'explore_graph',
      description:
        'List the findings the library reports about one method, model, task, dataset or concept, across all papers. Best for overviews and limitations.',
      schema: z.object({
        topic: z.string().trim().min(2).max(80).describe('One name, such as HotPotQA or Leiden community detection'),
      }),
      async run({ topic }) {
        const findings = await findFindings(topic, await listPaperUids(scope), FINDINGS)
        return findings.length > 0 ? showFacts(findings, topic) : suggestNames(`Nothing about "${topic}".`)
      },
    },
  ]

  return [
    {
      name: 'search_papers',
      description:
        'Find passages in the library whose meaning is close to the query. Best for specific facts, methods and explanations.',
      schema: z.object({
        query: z.string().trim().min(2).max(MAX_QUERY).describe('What to look for, in English, as a short phrase or question'),
      }),
      async run({ query }) {
        const { vector, matches } = await findPassages(query, scope)
        const linked = graph && matches.length > 0 ? await followGraph(vector, matches, scope) : []
        return { sources: [...matches, ...linked].map(({ uid, ...s }) => ({ id: uid, ...s })) }
      },
    },
    ...(graph ? graphTools : []),
    {
      name: 'search_arxiv',
      description: 'Search arXiv for papers that are not in the library. Returns titles and abstracts only.',
      schema: z.object({ query: z.string().trim().min(2).max(100).describe('Two to five English keywords') }),
      async run({ query }, signal) {
        const papers = await searchArxiv(query, signal).catch((error) => {
          if (signal?.aborted) throw error
          throw new ToolFailure(`arXiv search failed: ${error instanceof Error ? error.message : error}`)
        })
        return {
          sources: papers.map((p) => ({ id: `arxiv:${p.id}`, title: `${p.title} (${p.year})`, text: p.summary, url: p.url })),
        }
      },
    },
  ]
}
