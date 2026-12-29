import { expect, test } from 'bun:test'
import { toBibtex } from '../src/bibtex'

test('writes one entry for each paper, and says when the authors are missing', () => {
  const paper = { id: '2303.11366v4', url: 'https://arxiv.org/abs/2303.11366v4', title: 'Reflexion & {more}', authors: ['Noah Shinn', 'José Ñu'], summary: '', year: '2023' }
  const text = toBibtex(['Reflexion', 'Reflexion again', 'My 100% own report'], new Map([['Reflexion', paper], ['Reflexion again', paper]]))
  expect(text).toStartWith('@misc{shinn2023reflexion,\n  title = {{Reflexion \\& more}},\n  author = {Noah Shinn and José Ñu},\n  year = {2023},\n  eprint = {2303.11366},')
  expect(text).toContain('@misc{shinn2023reflexion2,')
  expect(text).toContain('title = {{My 100\\% own report}},\n  note = {Authors and year were not found on arXiv. Add them by hand}')
})
