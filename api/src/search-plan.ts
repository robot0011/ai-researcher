import { z } from 'zod'
import { retryOnce } from './extract'
import { LLMError, parseReply } from './llm'
import { RELATIONS, type RelationType } from './ontology'

// question --> one small model call --> kind of question and links to open --> code decides which tools the agent gets

const KINDS = {
  text: 'The answer stands in one place of a paper that the question names or describes: a fact, number, setting, definition, reason or explanation. A question about a detail of two or three named papers or methods is this too.',
  list: 'The answer has to be collected from the whole library: which, or how many, papers or methods use, extend, test on or are compared with something that the question names.',
  chain: 'The question does not name the thing it asks about, but describes it through its connection to something it does name. That connection has to be followed first.',
} as const

/** One call round holds three calls, and the first one is the search. */
const LINKS = 2

const PLAN_PROMPT = `You decide how the answer to a question about a library of research papers is looked up. You do not answer it. The kinds of question are:
${Object.entries(KINDS).map(([kind, meaning]) => `- "${kind}": ${meaning}`).join('\n')}

A graph holds the links between methods, models and datasets. The relations are:
${Object.entries(RELATIONS).map(([relation, { meaning }]) => `- ${relation}: ${meaning}`).join('\n')}

Rules:
- "links" holds what to open in the graph first, at most ${LINKS}: a "name" copied from the question, and a "relation", or null if none fits. The name can be on either side of the link.
- For "text", "links" is empty.
- If you hesitate between "text" and another kind, choose "text".
Examples:
- "How many layers does Alpha have?" is {"kind": "text", "links": []}
- "Do Alpha and Beta use the same tokenizer?" is {"kind": "text", "links": []}
- "Which papers train on BookCorpus?" is {"kind": "list", "links": [{"name": "BookCorpus", "relation": "EVALUATED_ON"}]}
- "Metode apa saja yang memakai Alpha?" is {"kind": "list", "links": [{"name": "Alpha", "relation": "USES"}]}
- "Who made the parser that Alpha is built on?" is {"kind": "chain", "links": [{"name": "Alpha", "relation": "USES"}]}
Reply with only JSON that has the keys "kind" and "links", as in the examples.`

const shape = z.object({
  kind: z.enum(Object.keys(KINDS) as [keyof typeof KINDS, ...(keyof typeof KINDS)[]]),
  links: z.array(z.object({
    name: z.string().trim().min(2).max(80),
    relation: z.enum(Object.keys(RELATIONS) as [RelationType, ...RelationType[]]).nullish(),
  })),
}).refine(({ kind, links }) => kind === 'text' || links.length > 0)

export interface SearchPlan {
  kind: keyof typeof KINDS
  links: { name: string; relation: RelationType | null }[]
  cost: number
}

interface PlanOptions {
  question: string
  generate: (system: string, user: string) => Promise<{ text: string; cost: number }>
}

/** Decides if a question needs the graph, and which links to open before the model searches by itself. */
export async function planSearch({ question, generate }: PlanOptions): Promise<SearchPlan> {
  let cost = 0
  const { kind, links } = await retryOnce(async () => {
    const reply = await generate(PLAN_PROMPT, `Question: ${question}`)
    cost += reply.cost
    const plan = shape.safeParse(parseReply(reply.text))
    if (!plan.success) throw new LLMError('The language model did not choose how to search.')
    return plan.data
  })
  const unique = new Map(links.map(({ name, relation }) => [`${name}|${relation ?? ''}`, { name, relation: relation ?? null }]))
  return { kind, links: kind === 'text' ? [] : [...unique.values()].slice(0, LINKS), cost }
}
