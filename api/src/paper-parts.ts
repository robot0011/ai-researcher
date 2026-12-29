// "4 CRAG › 4.2 Retrieval Evaluator" --> method. Papers name their sections freely, so this reads the names it knows and the place of the others.

export const PARTS = {
  abstract: 'the summary by the authors',
  introduction: 'the problem and what the paper adds',
  method: 'how it works',
  results: 'the experiments: data, set-up, comparisons and scores',
  limitations: 'limitations, discussion, future work and conclusion',
}
export type Part = keyof typeof PARTS

const SINGLE_LETTER = /^[A-Z](?:\.\d+)*\.?\s/
const NEITHER = /related works?|background|acknowledge?ments?|reproducib|title and authors/i
const RESULTS = /experiment|result|ablation|finding|set-?ups?\b|(?:evaluation|analys[ei]s)$/i
const METHOD = /method|approach/i
const LIMITATIONS = /limitation|discussion|conclusion|future work|broader impact/i

function byName(heading: string): Part | null | undefined {
  if (/^abstract/i.test(heading)) return 'abstract'
  if (/introduction/i.test(heading)) return 'introduction'
  // "Results and Discussion" holds the scores, "Discussion and Related Work" the discussion.
  if (RESULTS.test(heading)) return 'results'
  if (LIMITATIONS.test(heading)) return 'limitations'
  if (NEITHER.test(heading)) return null
  if (METHOD.test(heading)) return 'method'
  return undefined
}

/** The part of the paper that each section belongs to, for all sections in reading order. Null for the references, the appendix and what else no part covers. */
export function partsOf(sections: (string | null)[]): (Part | null)[] {
  let inExperiments = false
  let afterReferences = false
  return sections.map((section) => {
    if (section === null) return null
    const headings = section.split(' › ')
    const [top = ''] = headings
    if (/^(references|bibliography)/i.test(top)) afterReferences = true
    if (afterReferences || SINGLE_LETTER.test(top) || /^(?:\d+\.? )?appendi/i.test(top)) return null
    // A chapter called Experiments is all about them. In one named after a task, each section speaks for itself.
    const known = headings.map(byName).find((part) => part !== undefined)
    const part = known === undefined ? (inExperiments ? 'results' : 'method') : known
    if (part === 'results') inExperiments = true
    return part
  })
}
