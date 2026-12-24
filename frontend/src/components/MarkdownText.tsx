import React from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import 'katex/dist/katex.min.css'
import { CITATION } from '../citations.ts'
import { CitationMark } from './CitationMark.tsx'

// Kept outside the component, so a source number is not replaced, and does not lose focus, each time the page updates.
const COMPONENTS: Components = {
  sup: CitationMark,
  table: ({ children }) => <div className="table-scroll"><table>{children}</table></div>,
}

interface HastNode {
  type: string
  tagName?: string
  value?: string
  properties?: Record<string, unknown>
  children?: HastNode[]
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

function normalizeMathDelimiters(text: string): string {
  return text
    .replace(/\\\[([\s\S]*?)\\\]/g, (_, inner) => `$$\n${inner.trim()}\n$$`)
    .replace(/\\\(([\s\S]*?)\\\)/g, (_, inner) => `$${inner.trim()}$`)
}

export const MarkdownText: React.FC<{ content: string }> = ({ content }) => {
  const normalized = normalizeMathDelimiters(content)

  return (
    <div className="md-body">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeCitations, rehypeKatex]}
        // An image address can carry data out as soon as it is shown, and answers never need one.
        disallowedElements={['img']}
        components={COMPONENTS}
      >
        {normalized}
      </ReactMarkdown>
    </div>
  )
}
