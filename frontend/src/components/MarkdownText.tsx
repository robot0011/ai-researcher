import React from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import 'katex/dist/katex.min.css'

interface MarkdownTextProps {
  content: string
}

function normalizeMathDelimiters(text: string): string {
  return text
    .replace(/\\\[([\s\S]*?)\\\]/g, (_, inner) => `$$\n${inner.trim()}\n$$`)
    .replace(/\\\(([\s\S]*?)\\\)/g, (_, inner) => `$${inner.trim()}$`)
}

export const MarkdownText: React.FC<MarkdownTextProps> = ({ content }) => {
  const normalized = normalizeMathDelimiters(content)

  return (
    <div className="md-body">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeKatex]}
        // An image address can carry data out as soon as it is shown, and answers never need one.
        disallowedElements={['img']}
      >
        {normalized}
      </ReactMarkdown>
    </div>
  )
}
