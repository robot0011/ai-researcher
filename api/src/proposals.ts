import { eq, sql } from 'drizzle-orm'
import { citedNumbers } from './answer-writer'
import type { FoundSource } from './agent'
import { joinSources } from './blocks'
import { type StoredAnswer, saveTurn } from './chats'
import { type Citation, citationJson } from './citations'
import { db } from './db'
import { type ListedExperiment, listExperiments, sourcesOf } from './experiments'
import { generate } from './llm'
import { entityKey, mentions } from './names'
import type { Generate } from './paper-tasks'
import { createFile, readFile } from './project-files'
import { type Answers, type KnownExperiment, PARTS, type PartAnswer, type PartSuggestion, type ProposalPart, nextPart, suggestPart, writeProposal } from './proposal'
import { chatTurns, chats, libraries } from './schema'
import { findPassages, listPapers } from './search'

// A research plan in the making is an answer in a chat, so it is still there after the page was closed. The finished plan is a file.

export interface StoredProposal {
  uid: string
  status: 'open' | 'done'
  idea: string
  /** The idea is a gap from a saved file, so its words were checked before. */
  from_gap: boolean
  answers: Answers
  suggestions: Partial<Record<ProposalPart, PartSuggestion[]>>
}

type ProposalAnswer = StoredAnswer & { proposal: StoredProposal; citations: Citation[]; cost: number }

export class ProposalRefused extends Error {
  override name = 'ProposalRefused'
}

const PASSAGES = 8
const EXPERIMENTS = 30
const OPEN = 'Answer the questions below. The plan can be written when every part has an answer.'
const DONE = 'The research plan is written and kept in Files.'

const ask: Generate = (name, system, user, { think }) => generate(name, system, user, { json: true, think, maxTokens: 4_000 })

const uidField = sql<string>`${chatTurns.answer}->'proposal'->>'uid'`

async function find(uid: string, database: Pick<typeof db, 'select'> = db) {
  const [turn] = await database
    .select({ id: chatTurns.id, answer: chatTurns.answer, chatUid: chats.uid, libraryId: libraries.id, libraryUid: libraries.uid })
    .from(chatTurns).innerJoin(chats, eq(chatTurns.chatId, chats.id)).innerJoin(libraries, eq(chats.libraryId, libraries.id))
    .where(eq(uidField, uid)).for('update', { of: chatTurns })
  if (!turn) throw new ProposalRefused('This research plan is no longer there')
  return { ...turn, answer: turn.answer as ProposalAnswer }
}

/** Reads and changes it in one step, so two windows cannot overwrite each other. */
const change = (uid: string, edit: (found: Awaited<ReturnType<typeof find>>, tx: Pick<typeof db, 'insert'>) => ProposalAnswer | Promise<ProposalAnswer>) =>
  db.transaction(async (tx) => {
    const found = await find(uid, tx)
    if (found.answer.proposal.status === 'done') throw new ProposalRefused('This research plan is already written. Change it in Files')
    const answer = await edit(found, tx)
    await tx.update(chatTurns).set({ answer }).where(eq(chatTurns.id, found.id))
    return { ...answer, chat_uid: found.chatUid }
  })

/** `fileUid` names the file with the gaps that the idea was taken from. */
export async function startProposal({ libraryUid, chatUid, idea, fileUid }: { libraryUid: string; chatUid?: string | null; idea: string; fileUid?: string | null }) {
  const file = fileUid ? await readFile(fileUid) : null
  // An idea that is not in the file word for word is not a checked gap.
  if (fileUid && (file?.libraryUid !== libraryUid || file.kind !== 'gaps' || !file.blocks.some((b) => !b.byHand && b.text.includes(idea)))) {
    throw new ProposalRefused('This gap is no longer in the file')
  }
  const cited = citedNumbers(idea)
  const answer: ProposalAnswer = {
    role: 'assistant', kind: 'proposal', content: OPEN, cost: 0, created_at: new Date().toISOString(),
    citations: file ? file.sources.filter((s) => cited.has(s.number)) : [],
    proposal: { uid: `proposal_${crypto.randomUUID().replaceAll('-', '')}`, status: 'open', idea, from_gap: file !== null, answers: {}, suggestions: {} },
  }
  const saved = await saveTurn({ libraryUid, chatUid, question: `Research plan: ${idea.replace(/\*\*|\s*\[[\d, ]+\]/g, '')}`, answer })
  if (!saved) throw new ProposalRefused('Project not found')
  return { ...answer, chat_uid: saved.chatUid }
}

async function withSources(rows: ListedExperiment[]): Promise<KnownExperiment[]> {
  const texts = await sourcesOf(rows)
  return rows.map(({ paperUid, title, page, chunkUid, quote, ...row }) => ({ ...row, title, source: { id: chunkUid, paperUid, title, page, text: texts.get(chunkUid) ?? quote } }))
}

/** Papers close to the idea first. */
function nearestFirst(rows: ListedExperiment[], passages: { paperUid: string }[]) {
  const near = new Set(passages.map((p) => p.paperUid))
  return [...rows.filter((r) => near.has(r.paperUid)), ...rows.filter((r) => !near.has(r.paperUid))].slice(0, EXPERIMENTS)
}

const toCitations = (sources: FoundSource[]) => sources.map((s, i) => citationJson({ ...s, number: i + 1 }))

const wordsOf = ({ idea, answers }: StoredProposal) => `${idea.replace(/\*\*|\s*\[[\d, ]+\]/g, '')} ${answers.question?.text ?? ''}`.trim().slice(0, 600)

/** Asks the AI for options for one part. They are kept, so opening the chat again does not pay for them again. */
export async function suggestFor(uid: string, part: Exclude<ProposalPart, 'limits'>) {
  const { answer: { proposal }, libraryUid } = await db.transaction((tx) => find(uid, tx))
  if (proposal.status === 'done') throw new ProposalRefused('This research plan is already written. Change it in Files')
  const earlier = (answers: Answers) => Object.fromEntries(PARTS.slice(0, PARTS.indexOf(part)).flatMap((p) => (answers[p] ? [[p, answers[p]]] : []))) as Answers
  const before = earlier(proposal.answers)
  const [{ matches }, rows] = await Promise.all([findPassages(wordsOf(proposal), { libraryUid }, PASSAGES), part === 'evaluation' || part === 'question' ? listExperiments(libraryUid) : []])
  const passages = matches.map(({ uid, ...p }) => ({ id: uid, ...p }))
  const experiments = await withSources(nearestFirst(rows, passages))
  const { suggestions, sources, cost } = await suggestPart({ part, idea: proposal.idea, answers: before, passages, experiments, generate: ask })
  return change(uid, ({ answer }) => {
    if (!Bun.deepEquals(earlier(answer.proposal.answers), before)) throw new ProposalRefused('An earlier part was changed in the meantime. Ask for suggestions again')
    const used = new Set(suggestions.flatMap((s) => [...s.sources, ...(s.tested ?? []).map((t) => t.source)]))
    const cited = toCitations(sources).filter((s) => used.has(s.number))
    const joined = joinSources(answer.citations, cited)
    const numberOf = (n: number) => joined.sources.find((s) => s.chunk_uid === cited.find((c) => c.number === n)?.chunk_uid)?.number ?? []
    const renumbered = suggestions.map((s) => ({
      ...s, sources: [...new Set(s.sources.flatMap(numberOf))],
      ...(s.tested && { tested: s.tested.flatMap((t) => [numberOf(t.source)].flat().map((source) => ({ ...t, source }))) }),
    }))
    return { ...answer, cost: answer.cost + cost, citations: joined.sources, proposal: { ...answer.proposal, suggestions: { ...answer.proposal.suggestions, [part]: renumbered } } }
  })
}

/** Keeps the answer to one part. `suggestion` names an option by its place, so its text and sources come from the server. */
export const answerPart = (uid: string, part: ProposalPart, given: { text: string | null; suggestion?: number | null }) => change(uid, ({ answer }) => {
  const { answers, suggestions } = answer.proposal
  if (!answers[part] && nextPart(answers) !== part) throw new ProposalRefused('Answer the earlier parts first')
  const chosen = given.suggestion == null ? null : suggestions[part]?.[given.suggestion]
  if (given.suggestion != null && !chosen) throw new ProposalRefused('This suggestion is no longer there')
  const text = chosen ? chosen.text : given.text?.trim() || null
  if (text === null && part === 'question') throw new ProposalRefused('A research plan needs a research question')
  const kept: PartAnswer = chosen ? { text: chosen.text, sources: chosen.sources, from: 'ai' } : { text, from: 'user', sources: [] }
  // Suggestions for later parts were made for the old answer.
  const still = Object.fromEntries(PARTS.slice(0, PARTS.indexOf(part) + 1).flatMap((p) => (suggestions[p] ? [[p, suggestions[p]]] : [])))
  return { ...answer, proposal: { ...answer.proposal, answers: { ...answers, [part]: kept }, suggestions: still } }
})

/** Writes the plan and keeps it as a file. The chat then only names the file. */
export async function finishProposal(uid: string) {
  const { answer: { proposal, citations }, libraryUid } = await db.transaction((tx) => find(uid, tx))
  if (proposal.status === 'done') throw new ProposalRefused('This research plan is already written. Change it in Files')
  if (nextPart(proposal.answers)) throw new ProposalRefused('Some parts have no answer yet')
  const evaluation = proposal.answers.evaluation?.text ?? ''
  const [{ matches }, rows, papers] = await Promise.all([findPassages(wordsOf(proposal), { libraryUid }, PASSAGES), listExperiments(libraryUid), listPapers({ libraryUid })])
  const [known, nearby] = await Promise.all([withSources(rows.filter((r) => mentions(evaluation, entityKey(r.dataset)))), withSources(nearestFirst(rows, matches))])
  const { sources } = joinSources(joinSources(citations, toCitations(matches.map(({ uid, ...p }) => ({ id: uid, ...p })))).sources, toCitations(known.map((e) => e.source)))
  // The writer does not read the rows that are only there for the check.
  const { sources: all } = joinSources(sources, toCitations(nearby.map((e) => e.source)))
  const numbers = new Map(all.map((s) => [s.chunk_uid, s.number]))
  const numbered = (e: KnownExperiment) => ({ ...e, number: numbers.get(e.source.id) as number })
  const written = await writeProposal({
    idea: proposal.idea, fromGap: proposal.from_gap, answers: proposal.answers, sources,
    experiments: known.map(numbered), nearby: nearby.map(numbered),
    paperCount: papers.filter((p) => p.status === 'indexed').length, generate: ask,
  })
  return change(uid, async ({ answer, libraryId }, tx) => {
    if (!Bun.deepEquals(answer.proposal.answers, proposal.answers)) throw new ProposalRefused('An answer was changed while the plan was being written. Write it again')
    const used = citedNumbers(written.content)
    const file_uid = await createFile({ libraryId, kind: 'proposal', title: written.title, content: written.content, sources: all.filter((s) => used.has(s.number)) }, written.checked, tx)
    return { ...answer, content: DONE, file_uid, cost: answer.cost + written.cost, proposal: { ...answer.proposal, status: 'done' } }
  })
}
