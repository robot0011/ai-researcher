import { LLMError, generateText } from './llm'
import { type Knowledge, type Passage, addSetup, buildPrompt, checkFindings, parseKnowledge, resolveNames, withoutVagueNames } from './ontology'

const PASSAGES_PER_REQUEST = 40
const FINDINGS_PER_CHECK = 10
const PARALLEL_REQUESTS = 4

/** Reads the entities, relations and findings of one paper. A second look drops the findings that their passage does not state, and a third adds what the experiments were run with. */
export async function extractKnowledge(title: string, passages: Passage[]): Promise<Knowledge> {
  const found = join(await inBatches(passages, PASSAGES_PER_REQUEST, (batch) => {
    const numbered = batch.map((p, i) => `[${i + 1}] ${p.text}`).join('\n\n')
    return retryOnce(async () => parseKnowledge(await generateText('extract-findings', buildPrompt(), `Title: ${title}\n\n${numbered}`, { json: true }), batch))
  }))
  const supported = resolved(await onlySupported(title, found))
  return withoutVagueNames(await retryOnce(() =>
    addSetup(title, supported, passages, (system, user) => generateText('list-setup', system, user, { json: true }))))
}

async function onlySupported(title: string, found: Knowledge): Promise<Knowledge> {
  if (found.findings.length === 0) return found
  const checked = join(await inBatches(found.findings, FINDINGS_PER_CHECK, (findings) =>
    retryOnce(() => checkFindings(title, { ...found, findings }, (system, user) => generateText('check-findings', system, user, { json: true })))))
  const findings = new Map(checked.findings.map((f) => [f.claim.toLowerCase(), f]))
  return { ...checked, findings: [...findings.values()] }
}

const resolved = (graph: Knowledge) => withoutVagueNames(resolveNames([graph])[0] as Knowledge)

const join = (parts: Knowledge[]): Knowledge => ({
  entities: parts.flatMap((p) => p.entities),
  relations: parts.flatMap((p) => p.relations),
  findings: parts.flatMap((p) => p.findings),
})

async function inBatches<T, R>(items: T[], size: number, run: (batch: T[]) => Promise<R>): Promise<R[]> {
  const batches = Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size))
  const results: R[] = []
  for (let i = 0; i < batches.length; i += PARALLEL_REQUESTS) {
    results.push(...(await Promise.all(batches.slice(i, i + PARALLEL_REQUESTS).map(run))))
  }
  return results
}

/** Broken JSON and a slow reply are usually one-offs, so they get one more try. */
export async function retryOnce<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof LLMError || (error instanceof Error && error.name === 'TimeoutError')) return run()
    throw error
  }
}
