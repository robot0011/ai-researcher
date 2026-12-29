import { expect, test } from 'bun:test'
import { checkExperiments, readExperiments } from '../src/experiment-reader'

const passage = (id: number, text: string) => ({ id: `p_c${id}`, paperUid: 'p', title: 'Alpha: a better way', page: id, text })
const passages = [
  passage(1, 'We evaluate Alpha on PopQA and compare it with GPT-4. Earlier work used TriviaQA.'),
  passage(2, 'Table 1: accuracy. Alpha 54.9 72.4 Beta 40.3 61.0'),
]
const row = { method: 'Alpha', dataset: 'PopQA', baselines: ['GPT-4'], metrics: [], source: 1, quote: 'We evaluate Alpha on PopQA and compare it with GPT-4' }

test('keeps an experiment with a real quote, and names the page', () => {
  expect(checkExperiments([row], passages)).toEqual([expect.objectContaining({ method: 'Alpha', dataset: 'PopQA', baselines: ['GPT-4'], source: passages[0] })])
})

test('drops rows with an invented quote, dataset, method or passage, and the second of two equal rows', () => {
  const wrong = [{ ...row, quote: 'We tested everything everywhere' }, { ...row, dataset: 'HotpotQA' }, { ...row, method: 'Gamma' }, { ...row, source: 9 }, 'nonsense']
  expect(checkExperiments(wrong, passages)).toEqual([])
  expect(checkExperiments([row, { ...row, method: 'alpha' }], passages)).toHaveLength(1)
})

test('finds data by its abbreviation in a table, if the paper names it in full elsewhere', () => {
  const table = [passage(1, 'Table 1: EM. NQ TQA Alpha 44.5 56.8 45.2'), passage(2, 'We use Natural Questions.')]
  const named = (dataset: string) => checkExperiments([{ ...row, dataset, baselines: [], quote: 'Alpha 44.5 56.8 45.2' }], table)
  expect(named('Natural Questions (NQ)')).toHaveLength(1)
  expect(named('TriviaQA (TQA)')).toEqual([])
  expect(named('Natural Questions (WQ)')).toEqual([])
})

test('drops invented baselines, and keeps a score only from the quote or from a table row of the method', () => {
  const table = [passage(1, 'Accuracy on PopQA. Alpha 54.9 72.4 Beta 40.3 61.0')]
  const scored = (value: string) => checkExperiments([{ ...row, baselines: ['Beta', 'Omega'], quote: 'Accuracy on PopQA', metrics: [{ name: 'accuracy', value }] }], table)[0]
  expect(scored('54.9')).toMatchObject({ baselines: ['Beta'], metrics: [{ name: 'accuracy', value: '54.9' }] })
  expect(scored('40.3')?.metrics).toEqual([{ name: 'accuracy', value: null }])
  expect(scored('99.9')?.metrics).toEqual([{ name: 'accuracy', value: null }])
})

test('an unreadable reply is a failure, not a paper without experiments', async () => {
  expect(readExperiments(passages, async () => ({ text: '{}', cost: 0 }))).rejects.toThrow('unreadable')
  expect(await readExperiments(passages, async () => ({ text: '{"experiments": []}', cost: 0 }))).toEqual([])
})
