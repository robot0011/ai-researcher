import { expect, test } from 'bun:test'
import type { FoundSource } from '../src/agent'
import type { Citation } from '../src/citations'
import { type EditRequest, suggestEdit } from '../src/file-editor'

const source = (number: number, text: string): Citation => ({ number, chunk_uid: `p_c${number}`, paper_uid: 'p', title: `Paper ${number}`, text, page_number: number })
const SOURCES = [source(1, 'Cats sleep 16 hours a day.'), source(2, 'Dogs sleep 12 hours a day.')]
const sentence = (text: string, ...sources: number[]) => ({ text, sources })
const paragraph = (...sentences: object[]) => ({ blocks: [{ type: 'paragraph', sentences }] })

async function edit(before: string, replies: object[], options: Partial<EditRequest> = {}) {
  const prompts: string[] = []
  const run = suggestEdit({
    before, byHand: [], instruction: 'Make it shorter', sources: SOURCES,
    search: async () => [],
    generate: async (_name, _system, user) => {
      prompts.push(user)
      return { text: JSON.stringify(replies[prompts.length - 1]), cost: 0.01 }
    },
    ...options,
  })
  const tools: string[] = []
  while (true) {
    const next = await run.next()
    if (next.done) return { ...next.value, prompts, tools }
    if (next.value.type === 'calls') tools.push(...next.value.calls.map((c) => c.tool))
  }
}

test('writes the new text from sentences that name their sources', async () => {
  const { after, checked, added, cost, prompts } = await edit('Cats sleep for 16 hours each day [1]. Dogs sleep less [2].', [paragraph(sentence('Cats sleep 16 hours.', 1), sentence('Dogs sleep 12 [7].', 2, 2))])
  expect(after).toBe('Cats sleep 16 hours. [1] Dogs sleep 12. [2]')
  expect(checked).toEqual([after])
  expect([added, cost]).toEqual([[], 0.01])
  expect(prompts[0]).toContain('Make it shorter')
  expect(prompts[0]).toContain('Cats sleep 16 hours a day.')
})

test('asks once more about a sentence without a source or with a wrong number, and then changes nothing', async () => {
  for (const wrong of [sentence('Cats love fish.'), sentence('Cats sleep 18 hours.', 1), sentence('Cats sleep a lot.', 9)]) {
    const { after, prompts } = await edit('Cats sleep [1].', [paragraph(wrong), paragraph(sentence('Cats sleep a lot.', 1))])
    expect(after).toBe('Cats sleep a lot. [1]')
    expect(prompts[1]).toContain(wrong.text)
    await expect(edit('Cats sleep [1].', [paragraph(wrong), paragraph(wrong)])).rejects.toThrow(wrong.text)
  }
})

test('a sentence of the user may stay without a source, but keeps its mark', async () => {
  const own = 'I find this odd.'
  const reply = { blocks: [{ type: 'paragraph', sentences: [sentence('Cats sleep a lot.', 1)] }, { type: 'paragraph', sentences: [sentence(own)] }] }
  const { after, checked } = await edit(`Cats sleep [1].\n\n${own}`, [reply], { byHand: [own] })
  expect(after).toBe(`Cats sleep a lot. [1]\n\n${own}`)
  expect(checked).toEqual(['Cats sleep a lot. [1]'])
  // A number that only the user wrote is no evidence for a new sentence.
  const typed = 'Cats sleep 99 hours [1].'
  await expect(edit(typed, [paragraph(sentence('A cat sleeps 99 hours.', 1)), paragraph(sentence('A cat sleeps 99 hours.', 1))], { byHand: [typed] })).rejects.toThrow('99')
  // Copied as it is, it stays the user's, even with a source behind it.
  expect((await edit(typed, [paragraph(sentence('Cats sleep 99 hours.', 1))], { byHand: [typed] })).checked).toEqual([])
})

test('builds headings, lists and tables', async () => {
  const table = '| | A |\n|---|---|\n| **Sleep** | 16 hours [1] |\n| **Food** | Not reported |'
  const cells = (food: object) => ({ blocks: [{ type: 'table', header: ['', 'A'], rows: [[sentence('**Tidur**'), sentence('16 jam | hari', 1)], [sentence('**Makan**'), food]] }] })
  expect((await edit(table, [cells(sentence('Tidak dilaporkan'))])).after).toBe('|  | A |\n| --- | --- |\n| **Tidur** | 16 jam \\| hari [1] |\n| **Makan** | Tidak dilaporkan |')
  // A cell that had a source must keep one.
  const lost = { blocks: [{ type: 'table', header: ['', 'A'], rows: [[sentence('**Tidur**'), sentence('Lama')]] }] }
  await expect(edit(table, [lost, lost])).rejects.toThrow('Lama')
  const list = { blocks: [{ type: 'heading', level: 3, text: 'Sleep' }, { type: 'list', ordered: true, items: [{ level: 0, sentences: [sentence('Cats.', 1)] }, { level: 1, sentences: [sentence('Dogs.', 2)] }, { level: 0, sentences: [sentence('Both.', 1, 2)] }] }] }
  expect((await edit('3. Cats [1]', [list])).after).toBe('### Sleep\n\n3. Cats. [1]\n   - Dogs. [2]\n4. Both. [1][2]')
})

test('searches the papers once when the model asks for more, and numbers what it found', async () => {
  const found: FoundSource[] = [{ id: 'p_c2', title: 'Paper 2', text: 'Dogs sleep 12 hours a day.', page: 2, paperUid: 'p' }, { id: 'q_c0', title: 'New paper', text: 'Birds sleep 9 hours.', page: 4, paperUid: 'q' }]
  const asked: string[] = []
  const { after, added, tools, prompts } = await edit('Cats sleep [1].', [{ search: 'sleep of birds' }, paragraph(sentence('Birds sleep 9 hours.', 3))], { search: async (query) => { asked.push(query); return found } })
  expect(asked).toEqual(['sleep of birds'])
  expect(after).toBe('Birds sleep 9 hours. [3]')
  expect(added.map((s) => [s.number, s.chunk_uid, s.page_number])).toEqual([[3, 'q_c0', 4]])
  expect(tools).toEqual(['edit_text', 'search_papers', 'edit_text'])
  expect(prompts[1]).toContain('Birds sleep 9 hours.')
  await expect(edit('Cats [1].', [{ search: 'a' }, { search: 'b' }, { search: 'c' }])).rejects.toThrow()
})

test('says why when the model cannot make the edit, and disarms links', async () => {
  await expect(edit('Cats [1].', [{ cannot: 'No paper is about fish.' }])).rejects.toThrow('No paper is about fish.')
  expect((await edit('Cats [1].', [paragraph(sentence('See [this](https://x.example) ![a](https://x.example/b.png) now.', 1))])).after).not.toMatch(/\]\(/)
})
