import { expect, test } from 'bun:test'
import { fileName, wordPage } from '../src/to-word'
import type { Citation } from '../src/types'

test('a Word page lists only the cited sources, and no title can add markup', () => {
  const source = (number: number): Citation => ({ number, chunk_uid: `c${number}`, paper_uid: 'p', title: 'T', text: 'Private', page_number: number + 1 } as Citation)
  const page = wordPage('A <b> review', '<p>Text [2]</p>', 'Text [2]', [source(1), source(2)], () => 'Cats & <i>dogs</i>')
  expect(page).toContain('<h1>A &lt;b&gt; review</h1>\n<p>Text [2]</p>\n<h2>Sources</h2>\n<p>[2] Cats &amp; &lt;i&gt;dogs&lt;/i&gt;, p. 3</p>')
  expect(page).not.toContain('[1]')
})

test('a title becomes a name that Windows accepts', () => {
  expect(fileName('When? RAG: "yes"/no', 'doc')).toBe('When RAG yes no.doc')
  expect(fileName('???', 'bib')).toBe('file.bib')
})
