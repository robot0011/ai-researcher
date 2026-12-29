// Which names mean the same thing, such as "MS-MARCO" and "MSMARCO".

const withoutBrackets = (name: string) => name.replace(/\s*\([^)]*\)/g, '').trim() || name

/** PDFs write "naïve" with a dotless i and a loose accent. */
const withoutAccents = (name: string) => name.normalize('NFKD').replace(/\p{M}/gu, '').replaceAll('ı', 'i')

// "MS-MARCO" and "MSMARCO", or "Natural Questions (NQ)" and "Natural Questions", are one name.
export function toKey(name: string): string {
  const key = name.replace(/\s*\([^)]*\)\s*$/, '').toLowerCase().replace(/[^\p{L}\p{N}+#]/gu, '')
  return key || name.toLowerCase()
}

/** Like `toKey`, without anything in brackets, and "language models" is "language model". */
export const entityKey = (name: string) => toKey(withoutAccents(withoutBrackets(name))).replace(/(?<=\p{L}{3}[^s])s$/u, '')

/** Says whether a passage names something. Short names must be a word of their own, so that "RAG" is not found in "Self-RAG". */
export function mentions(passage: string, key: string): boolean {
  if (key.length > 5) return toKey(passage.replace(/[()]/g, ' ')).includes(key)
  return passage.split(/[^\p{L}\p{N}+#-]+/u).some((word) => word && entityKey(word) === key)
}

/** A quote may differ from the PDF in spaces, hyphens and quotation marks. */
export const toLetters = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
