import { expect, test } from 'bun:test'
import { DEFAULTS, checkPreferences } from '../src/preferences.ts'

test('keeps good sizes, and replaces the ones that would break the page', () => {
  const good = { textSize: 125, left: 300, right: 0.6 }
  expect(checkPreferences(good)).toEqual(good)
  expect(checkPreferences(null)).toEqual(DEFAULTS)
  expect(checkPreferences({ textSize: 900, left: 5, right: 7 })).toEqual({ textSize: 100, left: 200, right: 0.75 })
  expect(checkPreferences({ textSize: 'x', left: 'x', right: null })).toEqual(DEFAULTS)
})
