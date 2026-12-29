import { expect, test } from 'bun:test'
import { entityKey, mentions, toKey } from '../src/names'

test('ignores plural forms but keeps different names apart', () => {
  expect(entityKey('Large Language Models')).toBe(entityKey('large language model'))
  expect(entityKey('GPT-3')).not.toBe(entityKey('GPT-3.5'))
})

test('ignores accents, also the dotless i that PDFs give for "naïve"', () => {
  expect(entityKey('Na\u0131\u0308ve RAG')).toBe(entityKey('Naive RAG'))
  expect(entityKey('Naïve RAG')).toBe(entityKey('Naive RAG'))
})

test('gives one key to spellings of the same name, and different keys to different names', () => {
  expect(toKey('MS-MARCO')).toBe(toKey('MSMARCO'))
  expect(toKey('Natural Questions (NQ)')).toBe(toKey('Natural questions'))
  expect(toKey('C++')).not.toBe(toKey('C'))
  expect(toKey('HumanEval Rust')).not.toBe(toKey('HumanEval'))
})

test('finds a short name only as a word of its own, and a long one across a line break', () => {
  expect(mentions('Self-RAG is better', entityKey('RAG'))).toBe(false)
  expect(mentions('RAG is better', entityKey('RAG'))).toBe(true)
  expect(mentions('Tried on Curated- TREC.', entityKey('CuratedTREC'))).toBe(true)
})
