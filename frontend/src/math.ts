const CODE = /(```[\s\S]*?(?:```|$)|`[^`\n]+`)/
// An escaped sign, a block, or a pair around text without a space at its edges. Any other dollar sign is a price.
const DOLLARS = /\\\$|\$\$[\s\S]+?\$\$|\$(?=[^\s$])(?:\\.|[^$\\\n])*?(?<=\S)\$(?!\d)|\$/g
const OWN_LINE = /^([ \t]*)\$\$[ \t]*(\S.*?)[ \t]*\$\$[ \t]*((?:\[\d+(?:\s*,\s*\d+)*\]\s*)*[.,;]?)[ \t]*$/gm

/** Models write formulas in several ways. This leaves the one that remark-math reads. */
export function prepareMath(text: string): string {
  return text.split(CODE).map((part, i) => i % 2 === 1 ? part : part
    .replace(/\\\[([\s\S]*?)\\\]/g, (_, inner: string) => `$$${inner.trim().replace(/\s*\n\s*/g, ' ')}$$`)
    .replace(/\\\(([\s\S]*?)\\\)/g, (_, inner: string) => `$${inner.trim()}$`)
    .replace(DOLLARS, (found) => (found === '$' ? '\\$' : found))
    .replace(OWN_LINE, (_, indent: string, inner: string, rest: string) => ['$$', inner, '$$', ...(rest ? [rest] : [])].map((line) => indent + line).join('\n')),
  ).join('')
}
