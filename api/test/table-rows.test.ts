import { describe, expect, test } from 'bun:test'
import { findRows, groupRows, joinPage } from '../src/table-rows'

const valuesOf = (text: string, ...names: string[]) => findRows(text, names).map((r) => `${r.label}: ${r.values.join(' ')}`)

const groupsOf = (text: string, ...names: string[]) => groupRows(text, names.map((name) => findRows(text, [name]))).map((g) => g.map((r) => r?.values.join(' ') ?? 'none').join(' | '))
const pairsOf = (text: string) => groupsOf(text, 'Alpha', 'Beta')

describe('findRows', () => {
  const table = 'Method NQ WQ Small-7b Alpha 54.9 47.7 Beta* 29.0 0.7 Self-Alpha 49.0 69.1 Alpha (Ours) 59.8 - Table 1: Results.'

  test('reads the numbers behind a name, with a mark or remark in between', () => {
    expect(valuesOf(table, 'Alpha')).toEqual(['Alpha: 54.9 47.7', 'Alpha (Ours): 59.8 -'])
    expect(valuesOf(table, 'Beta')).toEqual(['Beta*: 29.0 0.7'])
  })

  test('never takes a variant for the thing itself', () => {
    expect(valuesOf(table, 'Self-Alpha')).toEqual(['Self-Alpha: 49.0 69.1'])
    expect(valuesOf('Alpha-Frozen 1.0 2.0 Gamma + Alpha 3.0 4.0 Gamma without Alpha 5.0 6.0 Alpha w/ Oracle 7.0', 'Alpha')).toEqual([])
  })

  test('knows a name that the table shortens', () => {
    expect(valuesOf('Alpha-Tok. 44.1 55.2/66.1 Alpha-Seq. 44.5 56.8/68.0', 'Alpha-Sequence')).toEqual(['Alpha-Seq.: 44.5 56.8/68.0'])
  })

  test('takes no numbers from sentences', () => {
    expect(valuesOf('We compare Alpha with 20 systems. Alpha (2020) is older.', 'Alpha')).toEqual([])
  })
})

test('pairs only rows of the same length, because a gap would shift the columns', () => {
  const text = 'Alpha 1.0 2.0 3.0 Beta 4.0 5.0 6.0 Beta 7.0 8.0'
  expect(pairsOf(text)).toEqual(['1.0 2.0 3.0 | 4.0 5.0 6.0'])
})

test('never pairs rows of two tables', () => {
  expect(pairsOf('Alpha 1.0 2.0 Beta 3.0 4.0 Table 1: One. Alpha 5.0 6.0 Beta 7.0 8.0 Table 2: Two.')).toEqual(['1.0 2.0 | 3.0 4.0', '5.0 6.0 | 7.0 8.0'])
})

test('pairs rows block by block when a table repeats both, and in every way when it does not', () => {
  expect(pairsOf('Small Alpha 1.0 Beta 2.0 Large Alpha 3.0 Beta 4.0')).toEqual(['1.0 | 2.0', '3.0 | 4.0'])
  expect(pairsOf('Alpha 1.0 Alpha (long) 2.0 Beta 3.0')).toEqual(['1.0 | 3.0', '2.0 | 3.0'])
})

test('joins the passages of a page, so that a row cut in two is whole again', () => {
  const page = joinPage([{ id: 'a', text: 'Beta 1.0 2.0 Alpha 3.0' }, { id: 'b', text: 'Alpha 3.0 4.0 and more' }])
  expect(page.text).toBe('Beta 1.0 2.0 Alpha 3.0 4.0 and more')
  expect(page.passageAt(0, 12).id).toBe('a')
  expect(page.passageAt(13, 26).id).toBe('b')
})

test('groups the rows of more than two things, and keeps a table that lacks one of them', () => {
  expect(groupsOf('Alpha 1.0 Beta 2.0 Gamma 3.0', 'Alpha', 'Beta', 'Gamma')).toEqual(['1.0 | 2.0 | 3.0'])
  expect(groupsOf('Alpha 1.0 Gamma 3.0', 'Alpha', 'Beta', 'Gamma')).toEqual(['1.0 | none | 3.0'])
  expect(groupsOf('Alpha 1.0', 'Alpha', 'Beta', 'Gamma')).toEqual([])
})
