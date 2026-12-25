import { startActiveObservation } from '@langfuse/tracing'
import type { AgentEvent, FoundSource } from './agent'
import { type AnswerEvents, EMPTY_LIBRARY } from './answer'
import { embed } from './embeddings'
import { env } from './env'
import { type GraphData, readEvidenceGraph } from './graph'
import { generate } from './llm'
import type { TaskPaper } from './paper-tasks'
import { type Clarification, type PlanStep, estimateCost, makePlan, needsApproval, stepCost } from './plan'
import { runPlan } from './plan-run'
import { type SearchScope, type Source, findPassages, listPapers, searchChunks } from './search'
import { describeSources, observeAgent } from './tracing'
import { explainFromWeb } from './web'

const PLAN_STEP = 'plan'
const CHECKED_PASSAGES = 8

/** A plan as it is kept in the chat. It holds the full question, because the message may only have been a follow-up. */
export interface StoredPlan {
  uid: string
  status: 'waiting' | 'running' | 'done' | 'cancelled'
  question: string
  language: string
  paper_uid: string | null
  steps: (PlanStep & { cost: number })[]
  /** Dollars for the parts that every plan has. */
  base_cost: number
}

type Bare = Extract<AgentEvent, { type: 'answer' }> & { graph: GraphData }
/** Nothing ran yet: the user has to approve the plan first. */
export type PlanAnswer = Bare & { kind: 'plan'; plan: StoredPlan }
/** The question can mean several things, and the user has to say which. */
export type ClarifyAnswer = Bare & { kind: 'clarify'; options: string[] }

const waiting = (cost: number): Omit<Bare, 'content'> => ({ type: 'answer', sources: [], cost, stopped: null, graph: { nodes: [], edges: [] } })

const indexedPapers = async (scope: SearchScope) => (await listPapers(scope)).filter((p) => p.status === 'indexed')

interface Options {
  signal?: AbortSignal
  /** False once the user has said what a question means, so it is not asked again. */
  mayAsk?: boolean
  mayUseWeb?: boolean
}

/** Writes a plan. A cheap one runs at once, and one that uses the web or reads many papers waits for the user. */
export async function* answerWithPlan(question: string, scope: SearchScope, { signal, mayAsk = true, mayUseWeb = true }: Options = {}): AsyncGenerator<Awaited<ReturnType<AnswerEvents['next']>>['value'] | PlanAnswer | ClarifyAnswer> {
  const papers = await indexedPapers(scope)
  if (papers.length === 0) {
    yield { ...waiting(0), content: EMPTY_LIBRARY, missing: true }
    return
  }
  yield { type: 'calls', calls: [{ id: PLAN_STEP, tool: 'make_plan', input: question.slice(0, 200) }] }
  const { steps, language, ask, cost } = await startActiveObservation('plan-question', async (chain) => {
    chain.update({ input: question, metadata: { ...scope } })
    const plan = await makePlan({ question, papers, mayAsk, mayUseWeb, generate: (system, user) => generate('make-plan', system, user, { json: true, signal }) })
    chain.update({ output: { steps: plan.steps, asks: plan.ask !== null } })
    return plan
  }, { asType: 'chain' })
  yield { type: 'results', results: [{ id: PLAN_STEP, found: steps.length, added: steps.length }] }

  if (ask) yield clarify(ask, cost)
  else if (needsApproval(steps, papers)) yield { ...waiting(cost), kind: 'plan', content: '', plan: toStore(question, language, scope, steps, papers) }
  else {
    for await (const event of runSteps(question, language, steps, papers, scope, signal)) yield event.type === 'answer' ? { ...event, cost: event.cost + cost } : event
  }
}

const clarify = ({ question, options }: Clarification, cost: number): ClarifyAnswer => ({ ...waiting(cost), kind: 'clarify', content: question, options })

const toStore = (question: string, language: string, scope: SearchScope, steps: PlanStep[], papers: TaskPaper[]): StoredPlan => ({
  uid: `plan_${crypto.randomUUID().replaceAll('-', '')}`,
  status: 'waiting',
  question,
  language,
  paper_uid: scope.paperUid ?? null,
  steps: steps.map((s) => ({ ...s, cost: stepCost(s, papers) })),
  base_cost: estimateCost([], papers),
})

/** The papers a stored plan may read now. One may have been deleted since the plan was written. */
export const papersOfPlan = (plan: StoredPlan, libraryUid: string) => indexedPapers({ libraryUid, paperUid: plan.paper_uid })

const toFound = ({ uid, ...source }: Source): FoundSource => ({ id: uid, ...source })

export const runSteps = (question: string, language: string, steps: PlanStep[], papers: TaskPaper[], scope: SearchScope, signal?: AbortSignal): AnswerEvents =>
  observeAgent('run-plan', { input: question, metadata: { ...scope, steps: steps.map((s) => s.do) } }, signal, async function* (agent) {
    const run = runPlan({
      question, language, steps, papers, maxCost: env.planMaxCostUsd,
      search: async (query, paperUid, limit) => (await findPassages(query, paperUid ? { ...scope, paperUid } : scope, limit)).matches.map(toFound),
      openEach: async (condition) => {
        const [vector] = (await embed([condition])) as [number[]]
        return async (paperUid) => (await searchChunks(vector, { ...scope, paperUid }, CHECKED_PASSAGES)).map(toFound)
      },
      searchWeb: async (query) => {
        const { explanation, cost } = await explainFromWeb({ question: query, language, generate: (system, user) => generate('explain-from-web', system, user, { web: true, signal }) })
        return { sources: explanation?.sources ?? [], cost }
      },
      generate: (name, system, user) => generate(name, system, user, { ...(name === 'write-plan-answer' ? { hidden: true } : { json: true }), ...(name === 'check-paper' && { maxTokens: 200 }), signal }),
    })
    for await (const event of run) {
      signal?.throwIfAborted()
      if (event.type !== 'answer') yield event
      else {
        agent.update({ output: event.content, metadata: { stopped: event.stopped ?? 'finished', cited: describeSources(event.sources) } })
        yield { ...event, graph: await readEvidenceGraph(event.sources.filter((s) => s.paperUid).map((s) => s.id)) }
      }
    }
  })
