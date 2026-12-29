import { expect, test } from 'bun:test'
import { type ReactNode, isValidElement } from 'react'
import ReactMarkdown from 'react-markdown'
import { READING } from '../src/components/MarkdownText'
import { prepareMath } from '../src/math'
import { type HtmlNode, blocksOf, joinBlocks } from '../src/to-markdown'

const el = (nodeName: string, childNodes: HtmlNode[] = [], attributes: Record<string, string> = {}): HtmlNode =>
  ({ nodeName, nodeValue: null, childNodes, textContent: childNodes.map((c) => c.textContent).join(''), getAttribute: (name) => attributes[name] ?? null })
const text = (value: string): HtmlNode => ({ nodeName: '#text', nodeValue: value, textContent: value, childNodes: [] })

/** What the page shows, as the nodes a browser would have. */
function toNodes(shown: ReactNode): HtmlNode[] {
  if (Array.isArray(shown)) return shown.flatMap(toNodes)
  if (typeof shown === 'string' || typeof shown === 'number') return [text(String(shown))]
  if (!isValidElement<Record<string, any>>(shown)) return []
  const { children, className, style, ...rest } = shown.props
  const inside = toNodes(children)
  if (typeof shown.type !== 'string') return inside
  if (shown.type === 'sup') return [el('BUTTON', inside, { class: 'cite' })]
  return [el(shown.type, inside, { ...rest, class: className ?? '', style: style?.textAlign ? `text-align: ${style.textAlign}` : '' })]
}
const back = (markdown: string) => joinBlocks(blocksOf(el('DIV', toNodes(ReactMarkdown({ ...READING, children: prepareMath(markdown) })))))

test('reads back what is shown', () => {
  for (const markdown of [
    '## In short\n\nCats sleep **long**, and *deeply*. [1][3] So `do_it` they do. [2]',
    '|  | CRAG | Self-RAG |\n| --- | ---: | --- |\n| **Cost** | $5 a \\| b [1] | low [2] |'.replace('$5', '\\$5'),
    '- One [1]\n- Two\n  - Inside\n3. Three\n4. Four',
    'The loss is $x_i^2$ here. [1]\n\n$$\n\\sum_i x_i\n$$',
    '> Quoted\n> \n> Twice',
    'A [link](https://example.org/a) and 2 \\* 3 \\* 4 and \\_so\\_ and snake_case',
    '```\ncode *here*\n```',
  ]) expect(back(markdown)).toBe(markdown)
})

test('reads what a browser makes of typing', () => {
  const p = (...nodes: HtmlNode[]) => el('P', nodes)
  // Enter leaves an empty paragraph, bold is a <b>, and joined lines get a <span>.
  expect(blocksOf(el('DIV', [p(text('One')), p(el('BR')), p(el('B', [text('Two ')]), el('SPAN', [text('three\u00a0')]))]))).toEqual(['One', '**Two** three'])
  expect(blocksOf(el('DIV', [p(text('Typed [2] and [1, 2].'))]))).toEqual(['Typed [2] and [1, 2].'])
  expect(blocksOf(el('DIV', [text('loose'), el('DIV', [el('BR')])]))).toEqual(['loose'])
  expect(blocksOf(el('DIV', [el('TABLE')]))).toEqual([])
})
