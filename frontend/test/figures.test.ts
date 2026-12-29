import { expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MarkdownText } from '../src/components/MarkdownText'
import { type TextPart, bodyText, drawnArea, figuresOf, findFigure } from '../src/figures.ts'
import { prepareMath } from '../src/math.ts'
import type { Citation } from '../src/types.ts'

const source = (number: number, paper_uid: string, text = ''): Citation => ({ number, chunk_uid: `c${number}`, paper_uid, text })
const keys = (figures: { source: Citation; number: number }[]) => figures.map((f) => `${f.source.paper_uid} ${f.number}`)

test('a figure belongs to the source that is cited with it', () => {
  const sources = [source(1, 'rag', 'See Figure 1 and Fig. 3.'), source(2, 'crag', 'Figure 2: An overview'), source(3, 'raptor', 'Figure 9: Not cited')]
  const { named, others } = figuresOf('RAG joins both parts [1].\nSee Figure 2 [2], and Figure 1 [1].', sources)
  expect(keys(named)).toEqual(['crag 2', 'rag 1'])
  expect(keys(others)).toEqual(['rag 3'])
})

test('a figure without a source is only shown when there is one paper it can come from', () => {
  expect(keys(figuresOf('It works [1].\n\nFigure 4 shows it.', [source(1, 'rag')]).named)).toEqual(['rag 4'])
  expect(keys(figuresOf('Both work [1][2].\n\nFigure 4 shows it.', [source(1, 'rag'), source(2, 'crag')]).named)).toEqual([])
})

test('a figure stands right after the paragraph, list item or table that names it', () => {
  const sources = [source(1, 'rag'), source(2, 'crag')]
  const shown = (content: string) => {
    const figures = figuresOf(prepareMath(content), sources).named
    return renderToStaticMarkup(createElement(MarkdownText, { content, figures, showFigures: (some) => `{${keys(some)}}` })).replace(/<sup.*?<\/sup>|<button.*?<\/button>|<\/?div[^>]*>|<\/?strong>|\[?<!-- -->\]?|\n/g, '')
  }
  expect(shown('It costs $5 and \\(x\\).\n\nSee **Figure 1** [1].\n\nEnd.')).toMatch(/<p>See Figure 1.*?<\/p>\{rag 1\}<p>End\.<\/p>$/)
  expect(shown('- One, Figure 1 [1] and Figure 2 [2].\n- Two.')).toMatch(/<li>One.*?\{rag 1,crag 2\}<\/li><li>Two\.<\/li>/)
  expect(shown('1. One.\n\n   Figure 1 [1].\n\n2. Two.')).toMatch(/Figure 1.*?<\/p>\{rag 1\}<\/li><li><p>Two/)
  expect(shown('| A |\n|---|\n| Figure 1 [1] |\n\nEnd.')).toMatch(/<\/table>\{rag 1\}<p>End/)
})

const page = { width: 600, height: 800 }
const line = (text: string, y: number, more: Partial<TextPart> = {}): TextPart => ({ text, font: 'body', x: 100, y, width: 400, height: 10, ...more })
const paragraph = (from: number, lines: number) => Array.from({ length: lines }, (_, i) => line('A long line of ordinary text in the paper', from + i * 12))
const body = { font: 'body', height: 10 }

test('a figure lies between the text above it and the end of its caption', () => {
  const parts = [...paragraph(100, 5), line('axis', 300, { font: 'other', width: 30 }), line('Figure 2: What it shows', 400), line('and the end of the caption.', 412, { width: 150 }), ...paragraph(450, 5)]
  expect(bodyText([parts])).toEqual(body)
  const area = findFigure(parts, page, body, 2)?.area
  expect(area?.y).toBeCloseTo(161.5)
  expect((area?.y ?? 0) + (area?.height ?? 0)).toBeCloseTo(425.5)
})

test('a sentence that begins with a figure is not its caption', () => {
  const parts = [...paragraph(100, 5), line('Figure 2. Besides, this goes on', 160), ...paragraph(172, 5)]
  expect(findFigure(parts, page, body, 2)).toBeNull()
})

test('has no area when nothing fits above the caption', () => {
  expect(findFigure([...paragraph(100, 5), line('Figure 2: Below its caption', 175)], page, body, 2)).toEqual({ area: null })
})

test('a drawing that touches the top edge is cut off', () => {
  const picture = (inkAt: number) => {
    const data = new Uint8ClampedArray(3 * 3 * 4).fill(255)
    data[inkAt * 4] = 0
    return { data, width: 3, height: 3 }
  }
  expect(drawnArea(picture(4))).toEqual({ x: 1, y: 1, width: 1, height: 1 })
  expect(drawnArea(picture(1))).toBeNull()
})
