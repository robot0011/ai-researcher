import { expect, test } from 'bun:test'
import { LLMError } from '../src/llm'
import type { Review } from '../src/review'
import { usesOnlyNumbersOf } from '../src/numbers'
import { listFindings, writePaperTable, writeReview } from '../src/review-writer'

const paper = (uid: string) => ({ uid, title: `Paper ${uid}` })
const claim = (id: number, uid: string, text: string) => ({
  id, paper: paper(uid), question: 1, text, conditions: 'GPT-3.5, 20 passages', quote: text,
  source: { id: `${uid}${id}`, paperUid: uid, title: `Paper ${uid}`, page: id, text: `Private passage ${id}` },
})
const review: Review = {
  claims: [claim(1, 'a', 'Accuracy falls from 56.1 to 41'), claim(2, 'b', 'Accuracy rises by 3 points'), claim(3, 'b', 'F1 is 1,200')],
  themes: [{ title: 'Noise', claims: [1, 2] }, { title: 'Length', claims: [1, 3] }],
  links: [{ from: 1, to: 2, kind: 'conditions', why: 'Other models.' }],
  dropped: 0, unconfirmed: 0, silent: [], failed: [], cost: 0, facts: new Map(),
}
const sentence = (text: string, ...claims: number[]) => ({ text, claims })
const good = { summary: [sentence('It depends.', 1, 2)], themes: [{ theme: 1, sentences: [sentence('Accuracy falls.', 2)] }, { theme: 2, sentences: [sentence('F1 is high.', 3)] }] }

const write = async (...replies: unknown[]) => {
  const prompts: string[] = []
  const written = await writeReview({ topic: 'noise', review, language: 'Indonesian', generate: async (_name, _system, user) => {
    prompts.push(user)
    return { text: JSON.stringify(replies.shift()), cost: 0.001 }
  } })
  return { ...written, prompts }
}

test('gives every sentence the sources of its claims, numbered in the order of the text', async () => {
  const { summary, themes, sources, cost } = await write(good)
  expect(summary).toBe('It depends. [1][2]')
  expect(themes).toEqual(['Accuracy falls. [2]', 'F1 is high. [3]'])
  // Every claim can be opened, so every source gets a number, also one that no sentence uses.
  expect(sources.map((s) => [s.number, s.id])).toEqual([[1, 'a1'], [2, 'b2'], [3, 'b3']])
  expect(cost).toBe(0.001)
})

test('the writer sees claims, themes and links, but never a passage', async () => {
  const { prompts: [prompt] } = await write(good)
  for (const part of ['Accuracy falls from 56.1 to 41', 'Noise', 'conditions', 'Other models.', 'Topic: noise', 'Write in Indonesian.']) expect(prompt).toContain(part)
  expect(prompt).not.toContain('Private passage')
})

test('leaves out a sentence without a known claim, or with a number that its claims do not have', async () => {
  const { summary, themes, left } = await write({
    summary: [sentence('Made up.'), sentence('Also made up.', 99), sentence('It falls to 41 [7].', 1)],
    themes: [{ theme: 1, sentences: [sentence('It falls to 40.', 1), sentence('It rises by 3.', 2, 99)] }, { theme: 9, sentences: [sentence('No such theme.', 1)] }],
  })
  expect(summary).toBe('It falls to 41. [1]')
  expect(themes[0]).toBe('It rises by 3. [2]')
  expect(left).toBe(3)
})

test('cites at most four claims for a sentence, first those that hold its numbers', async () => {
  const claims = [1, 2, 3, 4, 5].map((id) => claim(id, 'a', `Value ${id}0`))
  const summary = [sentence('All of them.', 1, 2, 3, 4, 5), sentence('It is 50.', 1, 2, 3, 4, 5), sentence('It is 60.', 1, 2, 3, 4, 5)]
  const written = await writeReview({ topic: 't', review: { ...review, claims, themes: [], links: [] }, language: 'English', generate: async () => ({ text: JSON.stringify({ summary, themes: [] }), cost: 0 }) })
  expect([written.summary, written.left]).toEqual(['All of them. [1][2][3][4] It is 50. [1][2][3][5]', 1])
})

test('compares numbers by value, in English and Indonesian spelling', () => {
  const source = 'From 56.1 to 48.0 with 1,200 passages on GPT-3.5'
  for (const text of ['turun dari 56,1 ke 48', '1200 passages', '1.200 passages', 'GPT-3.5 falls', 'no number']) expect(usesOnlyNumbersOf(text, source)).toBe(true)
  for (const text of ['56', '56.2', 'turun 8,1 poin', '561']) expect(usesOnlyNumbersOf(text, source)).toBe(false)
})

test('asks once more when nothing usable was written, and then fails', async () => {
  const empty = { summary: [], themes: [] }
  expect((await write(empty, good)).cost).toBe(0.002)
  expect(write(empty, { summary: 'x' })).rejects.toThrow(LLMError)
})

test('asks once more for a theme without text, and keeps what was already written', async () => {
  const broken = { summary: [sentence('First.', 1)], themes: [{ theme: 1, sentences: [sentence('Noise hurts.', 1)] }, { theme: 2, sentences: [{}, 20] }] }
  const second = { summary: [sentence('Second.', 1)], themes: [{ theme: 2, sentences: [sentence('F1 is high.', 3)] }] }
  const { summary, themes, cost, prompts } = await write(broken, second)
  expect([summary, themes]).toEqual(['Second. [1]', ['Noise hurts. [1]', 'F1 is high. [2]']])
  expect([cost, prompts.length]).toEqual([0.002, 2])
  expect((await write(good)).prompts).toHaveLength(1)
})

test('lists the findings of a theme that could not be written twice, and says so', async () => {
  const broken = { summary: [sentence('It depends.', 1)], themes: [{ theme: 1, sentences: [sentence('Noise hurts.', 1)] }] }
  const expected = ['Noise hurts. [1]', 'The text of this part could not be written this time. These are its findings as they were read in the papers.\n\n- **Paper a**: Accuracy falls from 56.1 to 41 [1]\n- **Paper b**: F1 is 1,200 [2]']
  expect((await write(broken, broken)).themes).toEqual(expected)
  // The second reply cannot be read at all.
  expect((await write(broken, 'nonsense')).themes).toEqual(expected)
})

test('puts every paper in the table, with its sources, also one that could not be read', async () => {
  const { sources } = await write(good)
  const fact = (text: string, id: string) => ({ text, source: { id, paperUid: 'a', title: 'Paper a', page: 1, text } })
  const facts = new Map([['a', { method: fact('Trains | a judge', 'a9'), tested_on: null, limitations: fact('Slow', 'a1') }]])
  const table = writePaperTable([paper('a'), paper('b'), paper('c')], { ...review, facts, failed: [paper('c')] }, sources)
  expect(table.split('\n')).toEqual([
    '| Paper | Method | Tested on | Result on this topic | Limitations |', '| --- | --- | --- | --- | --- |',
    '| **Paper a** | Trains \\| a judge [4] | Not stated | Accuracy falls from 56.1 to 41 [1] | Slow [1] |',
    '| **Paper b** | Could not be read | Could not be read | Accuracy rises by 3 points [2] F1 is 1,200 [3] | Could not be read |',
    '| **Paper c** | Could not be read | Could not be read | Could not be read | Could not be read |',
  ])
  expect(sources.at(-1)).toMatchObject({ number: 4, id: 'a9' })
})

test('lists the findings with their sources when the text could not be written, and says so', () => {
  const { summary, themes, sources } = listFindings(review, 0)
  expect(summary).toContain('could not be written')
  expect(themes[0]).toBe('- **Paper a**: Accuracy falls from 56.1 to 41 [1]\n- **Paper b**: Accuracy rises by 3 points [2]')
  expect(sources).toHaveLength(3)
})

test('without claims there is nothing to write, and no model is asked', async () => {
  const { summary, themes, cost } = await writeReview({ topic: 't', review: { ...review, claims: [], themes: [], links: [] }, language: 'English', generate: async () => { throw new Error('asked') } })
  expect([summary, themes, cost]).toEqual(['', [], 0])
})
