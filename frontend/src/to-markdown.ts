import { CITATION } from './citations.ts'

// Turns the shown text back into Markdown after the user typed in it. It knows only what MarkdownText can show.

/** The part of a DOM node that is read here. */
export interface HtmlNode {
  nodeName: string
  nodeValue: string | null
  textContent: string | null
  childNodes: ArrayLike<HtmlNode>
  getAttribute?: (name: string) => string | null
}

const BLOCKS = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'TABLE', 'BLOCKQUOTE', 'PRE', 'HR'])
const MARKS: Record<string, string> = { STRONG: '**', B: '**', EM: '*', I: '*', DEL: '~~', S: '~~' }

const nameOf = (node: HtmlNode) => node.nodeName.toUpperCase()
const childrenOf = (node: HtmlNode) => Array.from(node.childNodes)
const hasClass = (node: HtmlNode, name: string) => (node.getAttribute?.('class') ?? '').split(/\s+/).includes(name)
const isBlock = (node: HtmlNode) => BLOCKS.has(nameOf(node)) || hasClass(node, 'katex-display')

const escapeText = (text: string) => text.split(CITATION).map((part, i) => i % 2 === 1 ? part : part
  .replace(/[\\`*~<[\]$]/g, '\\$&')
  .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '\\_')).join('')

function find(node: HtmlNode, name: string): HtmlNode | null {
  for (const child of childrenOf(node)) {
    const found = nameOf(child) === name ? child : find(child, name)
    if (found) return found
  }
  return null
}

export const texOf = (node: HtmlNode) => (find(node, 'ANNOTATION')?.textContent ?? node.textContent ?? '').trim()

function inline(nodes: HtmlNode[]): string {
  let text = ''
  for (const node of nodes) {
    const name = nameOf(node)
    if (name === '#TEXT') text += escapeText((node.nodeValue ?? '').replace(/\s+/g, ' '))
    // The space before a source number is not shown.
    else if (hasClass(node, 'cite')) text += `${text && !/[\s\]]$/.test(text) ? ' ' : ''}[${node.textContent}]`
    else if (hasClass(node, 'katex') || hasClass(node, 'katex-error')) text += `$${texOf(node)}$`
    else if (name === 'BR') text += '\\\n'
    else if (name === 'CODE') text += `\`${node.textContent}\``
    else {
      const inner = inline(childrenOf(node))
      const mark = MARKS[name]
      const href = name === 'A' && node.getAttribute?.('href')
      if (mark && inner.trim()) text += inner.replace(/^(\s*)([\s\S]*?)(\s*)$/, (_, before: string, words: string, after: string) => before + mark + words + mark + after)
      else text += href ? `[${inner}](${href})` : inner
    }
  }
  return text
}

/** Without the empty line that the browser keeps at the end of what is typed. */
const paragraph = (nodes: HtmlNode[]) => inline(nodes).replace(/(\\\n|\s)+$/, '').replace(/ {2,}/g, ' ').trim()

const ALIGNMENT: Record<string, string> = { left: ':---', center: ':---:', right: '---:' }

function table(node: HtmlNode): string {
  const rows: HtmlNode[] = []
  const collect = (part: HtmlNode) => childrenOf(part).forEach((child) => (nameOf(child) === 'TR' ? rows.push(child) : collect(child)))
  collect(node)
  const lines = rows.map((row) => childrenOf(row).filter((cell) => ['TD', 'TH'].includes(nameOf(cell))))
  if (lines.length === 0) return ''
  const toLine = (cells: string[]) => `| ${cells.join(' | ')} |`
  // A cell holds one line, and a bar in it would start the next cell.
  const written = lines.map((cells) => toLine(cells.map((cell) => blocksOf(cell).join(' ').replace(/\\?\n/g, ' ').replace(/\|/g, '\\|'))))
  const rule = toLine((lines[0] ?? []).map((cell) => ALIGNMENT[/text-align:\s*(\w+)/.exec(cell.getAttribute?.('style') ?? '')?.[1] ?? ''] ?? '---'))
  return [written[0], rule, ...written.slice(1)].join('\n')
}

const indent = (text: string, by: number) => text.replace(/\n(?=[^\n])/g, `\n${' '.repeat(by)}`)

function list(node: HtmlNode): string[] {
  // shortcut: a new item does not renumber the items after it, because each item of a file is a block of its own.
  const start = Number(node.getAttribute?.('start') ?? 1)
  return childrenOf(node).filter((item) => nameOf(item) !== '#TEXT').flatMap((item, i) => {
    const mark = nameOf(node) === 'OL' ? `${start + i}. ` : '- '
    const text = blocksOf(item).reduce((all, block) => all + (all && (isItem(block) ? '\n' : '\n\n')) + block, '')
    return text ? [mark + indent(text, mark.length)] : []
  })
}

/** The paragraphs, headings, tables and list items in an element, each as Markdown. */
export function blocksOf(root: HtmlNode): string[] {
  const blocks: string[] = []
  let loose: HtmlNode[] = []
  const endLine = () => {
    blocks.push(paragraph(loose))
    loose = []
  }
  for (const node of childrenOf(root)) {
    if (!isBlock(node)) {
      loose.push(node)
      continue
    }
    endLine()
    const name = nameOf(node)
    if (hasClass(node, 'katex-display')) blocks.push(`$$\n${texOf(node)}\n$$`)
    else if (/^H\d$/.test(name)) {
      const words = paragraph(childrenOf(node)).replace(/\\?\n/g, ' ')
      blocks.push(words && `${'#'.repeat(Number(name[1]))} ${words}`)
    } else if (name === 'UL' || name === 'OL') blocks.push(...list(node))
    else if (name === 'TABLE') blocks.push(table(node))
    else if (name === 'PRE') blocks.push(`\`\`\`\n${(node.textContent ?? '').replace(/\n$/, '')}\n\`\`\``)
    else if (name === 'BLOCKQUOTE') blocks.push(joinBlocks(blocksOf(node)).replace(/^/gm, '> '))
    else if (name === 'HR') blocks.push('---')
    else blocks.push(...blocksOf(node))
  }
  endLine()
  return blocks.filter(Boolean)
}

const isItem = (text: string) => /^(?:[-*+]|\d+[.)])\s/.test(text)

/** The same blank lines as `replaceBlocks` in the API. */
export const joinBlocks = (blocks: string[]) => blocks.reduce((text, block, i) => text + (i === 0 ? '' : isItem(block) && isItem(blocks[i - 1] ?? '') ? '\n' : '\n\n') + block, '')
