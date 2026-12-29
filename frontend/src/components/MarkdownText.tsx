import React, { createContext, useContext } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import 'katex/dist/katex.min.css'
import { CITATION } from '../citations.ts'
import type { NamedFigure } from '../figures.ts'
import { prepareMath } from '../math.ts'
import { CitationMark } from './CitationMark.tsx'

const FigureContext = createContext<(numbers: number[]) => React.ReactNode>(() => null)
const FigurePlace: React.FC<{ title?: string }> = ({ title = '' }) => useContext(FigureContext)(title.split(' ').map(Number))

// Kept outside the component, so a source number is not replaced, and does not lose focus, each time the page updates.
const COMPONENTS: Components = {
  sup: CitationMark,
  figure: FigurePlace,
  table: ({ children }) => <div className="table-scroll"><table>{children}</table></div>,
}

/** How every text is read, also in the test that turns it back into Markdown. */
export const READING = {
  remarkPlugins: [remarkGfm, remarkMath],
  rehypePlugins: [rehypeCitations, rehypeKatex],
  // An image address can carry data out as soon as it is shown, and answers never need one.
  disallowedElements: ['img'],
}

interface HastNode {
  type: string
  tagName?: string
  value?: string
  properties?: Record<string, unknown>
  children?: HastNode[]
  position?: { start: { offset?: number }; end: { offset?: number } }
}

/** Marks the place of each figure: after the paragraph, list item or table that names it. */
function rehypeFigures(figures: NamedFigure[]) {
  const place = (parent: HastNode, at: number, index: number): void => {
    const children = (parent.children ??= [])
    const named = children.findIndex(({ position }) => position && (position.start.offset ?? 0) <= at && at < (position.end.offset ?? 0))
    const block = children[named]
    if (block && ['ul', 'ol', 'li', 'blockquote'].includes(block.tagName ?? '')) return place(block, at, index)
    // The text of a short list item stands in it without a paragraph.
    const after = block && (parent.tagName !== 'li' || block.tagName === 'p') ? named + 1 : children.length
    const same = children[after === children.length ? after - 1 : after]
    if (same?.tagName === 'figure') same.properties = { title: `${same.properties?.title} ${index}` }
    else children.splice(after, 0, { type: 'element', tagName: 'figure', properties: { title: String(index) }, children: [] })
  }
  return (tree: HastNode) => figures.forEach(({ at }, index) => place(tree, at, index))
}

// Turns [2] and [1, 3] in the text into buttons. Code, formulas and links stay as they are.
function rehypeCitations() {
  const split = (node: HastNode): HastNode[] => {
    if (node.type !== 'text' || !node.value) {
      if (!['code', 'pre', 'a'].includes(node.tagName ?? '')) node.children = node.children?.flatMap(split)
      return [node]
    }
    return node.value.split(CITATION).flatMap<HastNode>((part, i, parts) =>
      i % 2 === 0
        ? [{ type: 'text', value: i < parts.length - 1 ? part.trimEnd() : part }]
        : (part.match(/\d+/g) ?? []).map((number) => ({ type: 'element', tagName: 'sup', properties: { title: number }, children: [{ type: 'text', value: number }] })),
    )
  }
  return (tree: HastNode) => void split(tree)
}

interface MarkdownTextProps {
  content: string
  /** Found in the text that `prepareMath` returns, because their places are counted in it. */
  figures?: NamedFigure[]
  showFigures?: (figures: NamedFigure[]) => React.ReactNode
}

export const MarkdownText: React.FC<MarkdownTextProps> = ({ content, figures = [], showFigures }) => (
  <div className="md-body">
    <FigureContext.Provider value={(numbers) => showFigures?.(figures.filter((_, i) => numbers.includes(i)))}>
      <ReactMarkdown
        {...READING}
        rehypePlugins={[[rehypeFigures, figures], ...READING.rehypePlugins]}
        components={COMPONENTS}
      >
        {prepareMath(content)}
      </ReactMarkdown>
    </FigureContext.Provider>
  </div>
)
