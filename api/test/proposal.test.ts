import { expect, test } from 'bun:test'
import { type Answers, type KnownExperiment, nextPart, suggestPart, writeProposal } from '../src/proposal'

const passage = { id: 'p_c1', paperUid: 'p', title: 'Alpha', page: 3, text: 'Alpha loses 12 points on long questions.' }
const experiment: KnownExperiment = { title: 'Beta', method: 'Beta', dataset: 'PopQA', baselines: ['GPT-4'], metrics: [{ name: 'accuracy', value: '54.9' }], source: { id: 'q_c2', paperUid: 'q', title: 'Beta', page: 5, text: 'We test Beta on PopQA.' } }
const reply = (value: object) => async () => ({ text: JSON.stringify(value), cost: 0.01 })
const user = (text: string | null) => ({ text, from: 'user' as const, sources: [] })
const complete: Answers = {
  question: user('Does it help?\n\n# Not a heading [7]'), hypothesis: { text: 'It will help.', from: 'ai', sources: [1] }, method: user(null), evaluation: user('PopQA with accuracy'), limits: user('3 weeks'),
}
const write = (value: object, more: object = {}) => writeProposal({
  idea: 'My idea', fromGap: false, answers: complete, paperCount: 4, generate: reply(value), experiments: [{ ...experiment, number: 2 }],
  sources: [{ number: 1, chunk_uid: 'p_c1', title: 'Alpha', text: passage.text }, { number: 2, chunk_uid: 'q_c2', title: 'Beta', text: experiment.source.text }], ...more,
})
const written = { title: 'A plan', background: [{ text: 'Alpha loses 12 points.', sources: [1] }], steps: ['Build it.', 'Measure for 3 weeks.'], risks: ['It may fail.'] }

test('asks for the parts in order, and "not known yet" counts as an answer', () => {
  expect(nextPart({})).toBe('question')
  expect(nextPart({ question: user('Why?'), hypothesis: user(null) })).toBe('method')
  expect(nextPart(complete)).toBeNull()
})

test('drops a suggestion with a number that no source holds, and sources that do not exist', async () => {
  const { suggestions } = await suggestPart({
    part: 'hypothesis', idea: 'Long questions', answers: {}, passages: [passage], experiments: [],
    generate: reply({ options: [{ text: 'It gains 12 points [1].', sources: [1, 9] }, { text: 'It gains 40 points.', sources: [1] }, { text: '', sources: [] }] }),
  })
  expect(suggestions).toEqual([{ text: 'It gains 12 points.', sources: [1] }])
})

test('suggests only data that a paper of the project really used', async () => {
  const { suggestions } = await suggestPart({
    part: 'evaluation', idea: 'Long questions', answers: {}, passages: [passage], experiments: [experiment],
    generate: reply({ options: [{ text: 'PopQA with accuracy.', sources: [2] }, { text: 'HotpotQA with F1.', sources: [2] }, { text: 'PopQA with accuracy.', sources: [1] }] }),
  })
  expect(suggestions).toEqual([{ text: 'PopQA with accuracy.', sources: [2] }])
})

test('writes the answers word for word and says who decided what', async () => {
  const { title, content, checked } = await write(written)
  expect(title).toBe('A plan')
  expect(content).toContain('## Research question\n\nDoes it help?\n\nNot a heading\n\n*Decided by you.*')
  expect(content).toContain('It will help. [1]\n\n*Suggested by the AI and chosen by you.*')
  expect(content).toContain('## Method\n\n*Not decided yet.*')
  expect(content).toContain('| PopQA | Beta [2] | Beta | GPT-4 | accuracy 54.9 |')
  expect(content).toContain('compared only with the 4 papers')
  for (const typed of ['My idea', 'Does it help?', 'Not a heading', 'PopQA with accuracy', '3 weeks']) expect(checked).not.toContain(typed)
  expect(checked).toContain('It will help. [1]')
})

test('leaves out background without a source and numbers that nobody gave', async () => {
  const { content } = await write({ ...written, background: [{ text: 'Everyone knows.', sources: [] }, { text: 'It loses 90 points.', sources: [1] }], steps: ['Build it.', 'Rent 80 machines.'], risks: ['It costs $500.'] })
  for (const text of ['Everyone knows', '90 points', '80 machines', '$500', '## Background', '## Risks']) expect(content).not.toContain(text)
  expect(content).toContain('1. Build it.')
})

test('an incomplete plan is not written, and an unusable reply is a failure', async () => {
  expect(write(written, { answers: { question: user('Why?') } })).rejects.toThrow('not complete')
  expect(write({ title: 'A plan', background: [], steps: [], risks: [] })).rejects.toThrow('no usable work steps')
})
