import { startActiveObservation } from '@langfuse/tracing'
import { z } from 'zod'
import { type AgentTool, ToolFailure } from './agent'
import { searchArxiv } from './arxiv'
import { embed } from './embeddings'
import { findFindings } from './graph'
import { type SearchScope, listPaperUids, searchChunks } from './search'
import { describeSources } from './tracing'

const FINDINGS = 8
export const FINDINGS_NOTE = 'Findings in these passages:'

// The scope is fixed by the request. The model cannot see or change it, and no tool writes anything.
export const createTools = (scope: SearchScope): AgentTool[] => defineTools(scope).map((tool) => ({
  ...tool,
  run: (args, signal) => startActiveObservation(tool.name, async (observation) => {
    observation.update({ input: args })
    const result = await tool.run(args, signal)
    // A note next to sources holds findings from the papers. Without sources it only suggests names.
    observation.update({ output: result.sources.length > 0 ? describeSources(result.sources) : (result.note ?? 'Nothing found.') })
    return result
  }, { asType: 'tool' }),
}))

function defineTools(scope: SearchScope): AgentTool[] {
  return [
    {
      name: 'search_papers',
      description:
        'Find passages in the library whose meaning is close to the query. Best for specific facts, methods and explanations.',
      schema: z.object({
        query: z.string().trim().min(2).max(300).describe('What to look for, in English, as a short phrase or question'),
      }),
      async run({ query }) {
        const [vector] = (await embed([query])) as [number[]]
        const found = await searchChunks(vector, scope)
        return { sources: found.map(({ uid, ...s }) => ({ id: uid, ...s })) }
      },
    },
    {
      name: 'explore_graph',
      description:
        'List the findings the library reports about one concept, method, dataset or model, across all papers, with their metrics. Best for results, comparisons and overviews.',
      schema: z.object({
        topic: z.string().trim().min(2).max(80).describe('One name, such as HotPotQA or Leiden community detection'),
      }),
      async run({ topic }) {
        const { findings, suggestions } = await findFindings(topic, await listPaperUids(scope), FINDINGS)
        if (findings.length === 0) {
          const names = suggestions.join(', ')
          return { sources: [], note: names ? `Nothing about "${topic}". Names in the graph: ${names}` : undefined }
        }
        const uids = [...new Set(findings.map((f) => f.chunkUid))]
        const [vector] = (await embed([topic])) as [number[]]
        const passages = await searchChunks(vector, { ...scope, chunkUids: uids }, uids.length)
        const claims = findings.map((f) => `- ${f.claim}${f.metrics.length > 0 ? ` (${f.metrics.join('; ')})` : ''}`)
        return {
          sources: passages.map(({ uid, ...s }) => ({ id: uid, ...s, via: [topic] })),
          note: `${FINDINGS_NOTE}\n${claims.join('\n')}`,
        }
      },
    },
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
