import type { AgentEvent } from './agent'
import type { GraphData } from './graph'

// Greetings, thanks and questions about the app need no search. Facts always go through the library, so this never gives any.
// The router sometimes takes a question for small talk. The reply is then only a mark, and the question is searched after all.

const NEEDS_SEARCH = 'NEEDS_SEARCH'

const systemPrompt = (language: string, papers: number) => `You are the assistant in AI Researcher, an app for reading research papers. The user greets you, thanks you, asks about the app, or refers to something said before. Reply in ${language}, warmly, in one to three short sentences and without a list.
What the app does:
- It answers questions from the papers in the user's project and cites the page of every claim.
- It compares two to five methods, models or papers in a table, it lists research gaps, and it writes literature reviews. The results are kept in Files.
- It finds new papers on arXiv, and the user chooses which ones to add. A PDF can also be uploaded in the panel on the left.
${papers === 0 ? '- The project is empty. Suggest to upload a PDF, or to ask for papers on a topic.' : `- The project holds ${papers} paper${papers === 1 ? '' : 's'}.`}
Name features only if the user asks what you can do, or needs one to get started. Do not invent other features.
You see only this one message. If it refers to something said before, such as "explain that more", say that it is not clear to you what is meant, and ask for the topic.
Never state a fact about research or about the world. If the message asks for one, or for anything else that is not about the app, reply only ${NEEDS_SEARCH}, and the app searches for it. Never say that you searched or read something.`

interface Message {
  message: string
  language: string
  papers: number
  generate: (system: string, user: string) => Promise<{ text: string; cost: number }>
}

export type ChatReply = Extract<AgentEvent, { type: 'answer' }> & { kind: 'chat'; graph: GraphData }

/** `answer` is null when the message needs a search. */
export async function replyToChat({ message, language, papers, generate }: Message): Promise<{ answer: ChatReply | null; cost: number }> {
  const { text, cost } = await generate(systemPrompt(language, papers), message)
  if (text.includes(NEEDS_SEARCH)) return { answer: null, cost }
  return { answer: { type: 'answer', kind: 'chat', content: text.trim(), sources: [], cost, stopped: null, missing: false, graph: { nodes: [], edges: [] } }, cost }
}
