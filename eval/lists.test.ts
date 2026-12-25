import { expect, test } from 'bun:test'
import { compare, parseNamed, scoreList } from './lists'

const key = { papers: ['a', 'b', 'c', 'd'], optional: ['x'] }
const all = new Set(['a', 'b', 'c', 'd', 'x', 'y'])

test('a list is scored by what it finds and by what is wrong in it', () => {
  expect(scoreList(key, { papers: ['a', 'b', 'c', 'd'], others: 0 }, all)).toEqual({ found: 4, needed: 4, extra: 0, f1: 1 })
  expect(scoreList(key, { papers: ['a', 'b', 'y'], others: 1 }, all)).toEqual({ found: 2, needed: 4, extra: 2, f1: 0.5 })
  expect(scoreList(key, { papers: [], others: 0 }, all).f1).toBe(0)
})

test('an optional paper neither helps nor hurts, and papers outside the library are not expected', () => {
  expect(scoreList(key, { papers: ['a', 'b', 'c', 'd', 'x'], others: 0 }, all).f1).toBe(1)
  expect(scoreList(key, { papers: ['a'], others: 0 }, new Set(['a', 'y']))).toEqual({ found: 1, needed: 1, extra: 0, f1: 1 })
})

test('reads one line for every answer, and refuses anything else', () => {
  expect(parseNamed('1 a,b +0\n2 none +2', 2, all)).toEqual([{ papers: ['a', 'b'], others: 0 }, { papers: [], others: 2 }])
  expect(() => parseNamed('1 a +0', 2, all)).toThrow('2')
  expect(() => parseNamed('1 zzz +0', 1, all)).toThrow('zzz')
  expect(() => parseNamed('1 a +0\n1 a +0', 1, all)).toThrow('twice')
})

test('compares two methods question by question', () => {
  const result = compare({ q1: [1, 0.8], q2: [0.5], q3: [0.2] }, { q1: [0.5, 0.5], q2: [0.5], q3: [0.4] })
  expect(result).toMatchObject({ questions: 3, wins: 1, ties: 1, losses: 1 })
  expect(result.difference).toBeCloseTo((0.4 + 0 - 0.2) / 3)
  expect(result.low).toBeLessThanOrEqual(result.difference)
  expect(result.high).toBeGreaterThanOrEqual(result.difference)
})
