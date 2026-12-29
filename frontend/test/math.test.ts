import { expect, test } from 'bun:test'
import { prepareMath } from '../src/math.ts'

test('brackets of LaTeX become dollar signs', () => {
  expect(prepareMath('Score \\(x_i\\) here')).toBe('Score $x_i$ here')
  expect(prepareMath('\\[\na = b\n\\]')).toBe('$$\na = b\n$$')
})

test('a formula on its own line gets its own block, also in a list and before a source', () => {
  expect(prepareMath('$$a = b$$')).toBe('$$\na = b\n$$')
  expect(prepareMath('- Loss:\n  $$a = b$$ [1].')).toBe('- Loss:\n  $$\n  a = b\n  $$\n  [1].')
  expect(prepareMath('where $$a$$ holds')).toBe('where $$a$$ holds')
})

test('prices are not formulas', () => {
  expect(prepareMath('from $0.0002 to $0.0007 per answer')).toBe('from \\$0.0002 to \\$0.0007 per answer')
  expect(prepareMath('$5 for $x$')).toBe('\\$5 for $x$')
  expect(prepareMath('already \\$5')).toBe('already \\$5')
})

test('code stays as it is', () => {
  const code = 'Run `echo $HOME` or\n```\n$$x$$\n```'
  expect(prepareMath(code)).toBe(code)
})
