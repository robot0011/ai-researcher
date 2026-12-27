import { expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { Glob } from 'bun'
import { chunkBlocks, readPaper } from '../api/src/pdf'
import { loadQuestions } from './questions'
import { holds } from './score'

const sets = await Promise.all((['library', 'cross', 'graph', 'graph-final', 'parts', 'fresh', 'dev', 'final'] as const).map((set) => loadQuestions(set)))
const questions = sets.flat()

test('the library set asks 50 questions about all 20 papers', async () => {
  const library = await loadQuestions('library')
  expect(library).toHaveLength(50)
  expect(new Set(library.flatMap((q) => q.evidence.map((e) => e.paper ?? q.paper))).size).toBe(20)
})

test.each([['cross', 18], ['graph', 11], ['graph-final', 17]] as const)('every %s question needs at least two papers, or has no answer in them', async (set, size) => {
  const asked = await loadQuestions(set)
  expect(asked).toHaveLength(size)
  expect(asked.filter((q) => (q.id.startsWith('none-') ? q.evidence.length > 0 : new Set(q.evidence.map((e) => e.paper)).size < 2))).toEqual([])
})

test('no question is asked twice, so the final set stays unseen', () => {
  expect(new Set(questions.map((q) => q.id)).size).toBe(questions.length)
  expect(new Set(questions.map((q) => q.question.toLowerCase())).size).toBe(questions.length)
})

// The papers are not in git, so a fresh clone skips this.
const folder = `${import.meta.dir}/../sample_papers`
test.skipIf(!existsSync(folder))('every quote is on the page the question names', async () => {
  const passages = await Promise.all([...new Glob('*.pdf').scanSync(folder)].map(async (name) => {
    const { blocks } = await readPaper(await Bun.file(`${folder}/${name}`).bytes())
    return chunkBlocks(blocks).map((chunk) => ({ ...chunk, paper: name.split('_')[0] ?? name }))
  }))
  const wrong = questions.flatMap((q) => q.evidence
    .filter((e) => !passages.flat().some((p) => p.page === e.page && holds(q, p, e)))
    .map((e) => `${q.id}: "${e.quote}" p.${e.page}`))
  expect(wrong).toEqual([])
}, 30_000)
