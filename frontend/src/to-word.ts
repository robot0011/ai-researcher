import { citedNumbers, placeOf } from './citations.ts'
import { texOf } from './to-markdown.ts'
import type { Citation } from './types.ts'

const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

const STYLE = `@page Page { size: 21cm 29.7cm; margin: 2cm; } div.Page { page: Page; }
body { font-family: Calibri, sans-serif; font-size: 11pt; } h1 { font-size: 18pt; } h2 { font-size: 14pt; } h3 { font-size: 12pt; }
table { border-collapse: collapse; width: 100%; } th, td { border: 1px solid #999; padding: 4pt; vertical-align: top; text-align: left; font-size: 9pt; }`

/** A page that Word opens as a document. `body` is HTML, and the sources that the text cites follow it. */
// shortcut: this is HTML in a .doc file, so formulas stay TeX. Write a real .docx when a journal needs one.
export function wordPage(title: string, body: string, content: string, citations: Citation[], paperTitle: (source: Citation) => string): string {
  const cited = new Set(citedNumbers(content))
  const sources = citations.filter((c) => cited.has(c.number)).map((c) => `<p>[${c.number}] ${escape(paperTitle(c))}, ${escape(placeOf(c))}</p>`).join('\n')
  return `<html xmlns:w="urn:schemas-microsoft-com:office:word"><head><meta charset="utf-8"><title>${escape(title)}</title>
<!--[if gte mso 9]><xml><w:WordDocument><w:View>Print</w:View></w:WordDocument></xml><![endif]--><style>${STYLE}</style></head>
<body><div class="Page"><h1>${escape(title)}</h1>\n${body}${sources && `\n<h2>Sources</h2>\n${sources}`}</div></body></html>`
}

/** The shown text without what only works on the page: source buttons, their cards and drawn formulas. */
export function plainHtml(shown: Iterable<HTMLElement>): string {
  return Array.from(shown).map((element) => {
    const copy = element.cloneNode(true) as HTMLElement
    copy.querySelectorAll('.cite-card').forEach((card) => card.remove())
    copy.querySelectorAll('.cite').forEach((mark) => mark.replaceWith(`[${mark.textContent}]`))
    copy.querySelectorAll('.katex, .katex-error').forEach((formula) => formula.replaceWith(texOf(formula)))
    return copy.innerHTML
  }).join('\n')
}

export function download(name: string, type: string, text: string) {
  // Without the mark at the start, Word reads the file in an old character set.
  const address = URL.createObjectURL(new Blob([type === 'application/msword' ? '\ufeff' : '', text], { type }))
  const link = Object.assign(document.createElement('a'), { href: address, download: name })
  link.click()
  setTimeout(() => URL.revokeObjectURL(address), 1000)
}

export const fileName = (title: string, ending: string) => `${title.replace(/[\\/:*?"<>|\s]+/g, ' ').trim().slice(0, 80).trim() || 'file'}.${ending}`
