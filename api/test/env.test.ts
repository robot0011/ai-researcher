import { afterEach, expect, test } from 'bun:test'
import { positiveNumber } from '../src/env'

afterEach(() => {
  delete process.env.TEST_LIMIT
})

test('a limit falls back to its default when it is not set', () => {
  expect(positiveNumber('TEST_LIMIT', 5)).toBe(5)
})

test.each(['five', '0', '-1', 'Infinity'])('refuses %s as a limit', (value) => {
  process.env.TEST_LIMIT = value
  expect(() => positiveNumber('TEST_LIMIT', 5)).toThrow('TEST_LIMIT')
})
