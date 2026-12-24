import { expect, test } from 'bun:test'
import { type PaperNames, linkedPairs, namesOf } from './graph-shape'

const paper = (names: string[], broader: string[] = []): PaperNames => ({ names: new Set(names), broader: new Set(broader) })

test('links papers that share a name, a family or a task', () => {
  expect(linkedPairs([paper(['a']), paper(['a']), paper(['b']), paper(['c'])])).toBe(1)
  expect(linkedPairs([paper(['a'], ['rag']), paper(['b'], ['rag']), paper(['c']), paper(['rag']), paper(['d']), paper(['e'])])).toBe(3)
})

test('does not count a name that more than half of the papers share', () => {
  expect(linkedPairs([paper(['llm']), paper(['llm']), paper(['llm']), paper(['x'])])).toBe(0)
})

test('takes families and tasks only from what the findings are about', () => {
  const evidence = { uid: 'p', page: 1, text: 't' }
  const { names, broader } = namesOf({
    entities: [],
    findings: [{ kind: 'result', claim: 'c', evidence, subject: 'selfrag', comparedWith: [], datasets: ['popqa'], metrics: [] }],
    relations: [
      { source: 'selfrag', type: 'IS_A', target: 'rag' },
      { source: 'other', type: 'IS_A', target: 'family' },
      { source: 'selfrag', type: 'EVALUATED_ON', target: 'popqa' },
    ],
  })
  expect([[...names], [...broader]]).toEqual([['selfrag', 'popqa'], ['rag']])
})
