import { expect, test } from 'bun:test'
import { parseExtraction, toKey } from '../src/extract'

const passages = [{ uid: 'p_c0', page: 1, text: 'one' }, { uid: 'p_c1', page: 7, text: 'two' }]

test('keeps valid items and adds concepts that only a finding names', () => {
  const graph = parseExtraction('```json\n' + JSON.stringify({
    concepts: [{ name: 'RAG', description: 'Retrieval' }],
    findings: [{ claim: 'It works', passage: 2, concepts: ['rag', 'Leiden'], datasets: ['NQ', ''], metrics: [{ name: 'EM', value: 44.5 }, { name: 'F1' }] }],
    relations: [{ source: 'RAG', target: 'Leiden', type: 'uses' }, { source: 'RAG', target: 'Unknown', type: 'uses' }],
  }) + '\n```', passages)
  expect(graph.concepts.map((c) => c.key)).toEqual(['rag', 'leiden'])
  expect(graph.findings).toEqual([{
    claim: 'It works', evidence: passages[1]!, concepts: ['rag', 'leiden'],
    datasets: [{ key: 'nq', name: 'NQ' }], metrics: [{ name: 'EM', value: '44.5' }],
  }])
  expect(graph.relations).toHaveLength(1)
})

test('drops findings that cite a passage that does not exist', () => {
  for (const passage of [0, 3, 'x', null]) {
    expect(parseExtraction(JSON.stringify({ findings: [{ claim: 'Invented', passage }] }), passages).findings).toEqual([])
  }
})

test('reports unreadable output instead of returning an empty graph', () => {
  expect(() => parseExtraction('Sorry, I cannot do that.', passages)).toThrow('valid JSON')
})

test('gives one key to spellings of the same name, and different keys to different names', () => {
  expect(toKey('MS-MARCO')).toBe(toKey('MSMARCO'))
  expect(toKey('Natural Questions (NQ)')).toBe(toKey('Natural questions'))
  expect(toKey('C++')).not.toBe(toKey('C'))
  expect(toKey('HumanEval Rust')).not.toBe(toKey('HumanEval'))
})
