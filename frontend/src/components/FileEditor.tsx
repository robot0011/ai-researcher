import React, { useEffect, useRef } from 'react'
import { blocksOf, joinBlocks } from '../to-markdown.ts'

export interface ShownBlock {
  /** The block as Markdown. */
  text: string
  /** A copy of how the page shows it. */
  shown: HTMLElement
}

interface FileEditorProps {
  blocks: ShownBlock[]
  onChange: (content: string) => void
}

/** Lets the user type in the text as it is shown. A block that did not change keeps its Markdown to the letter, so it still counts as checked. */
export const FileEditor: React.FC<FileEditorProps> = ({ blocks, onChange }) => {
  const root = useRef<HTMLDivElement | null>(null)
  const originals = useRef(new Map<Node, ShownBlock>())
  const known = useRef(new Map<string, string>())

  // React does not know what is typed, so it must not manage these nodes.
  useEffect(() => {
    const editor = root.current
    if (!editor) return
    for (const block of blocks) {
      const written = blocksOf(block.shown)
      if (written.length === 1) known.current.set(written[0] ?? '', block.text)
      const copy = block.shown.cloneNode(true)
      originals.current.set(copy, block)
      editor.append(copy)
    }
    document.execCommand('defaultParagraphSeparator', false, 'p')
    editor.focus({ preventScroll: true })
    return () => editor.replaceChildren()
  }, [])

  const read = () => {
    const written = Array.from(root.current?.childNodes ?? []).flatMap((node) => {
      const original = originals.current.get(node)
      if (original && node.isEqualNode(original.shown)) return [original.text]
      const holder = document.createElement('div')
      holder.append(node.cloneNode(true))
      return blocksOf(holder).map((text) => known.current.get(text) ?? text)
    })
    onChange(joinBlocks(written))
  }

  return (
    <div
      ref={root}
      className="file-blocks file-typing"
      contentEditable
      role="textbox"
      aria-multiline="true"
      aria-label="Text"
      onInput={read}
      // Copied text brings colours and sizes that a file cannot hold.
      onPaste={(event) => {
        event.preventDefault()
        document.execCommand('insertText', false, event.clipboardData.getData('text/plain'))
      }}
      onDrop={(event) => event.preventDefault()}
    />
  )
}

/** Copies what the page shows, with source numbers and formulas as parts that can only be deleted whole. */
export function copyShown(blocks: { text: string }[], elements: Iterable<HTMLElement>): ShownBlock[] {
  return Array.from(elements).map((element, i) => {
    const shown = element.cloneNode(true) as HTMLElement
    shown.querySelectorAll('.cite-card').forEach((card) => card.remove())
    shown.querySelectorAll<HTMLElement>('.cite, .katex, .katex-error').forEach((part) => part.setAttribute('contenteditable', 'false'))
    shown.querySelectorAll('button.cite').forEach((button) => button.setAttribute('tabindex', '-1'))
    return { text: blocks[i]?.text ?? '', shown }
  })
}
