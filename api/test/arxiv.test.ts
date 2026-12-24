import { afterAll, afterEach, expect, spyOn, test } from 'bun:test'
import { ArxivError, buildArxivQuery, downloadArxivPdf, isArxivId, parseArxiv } from '../src/arxiv'

const fetchSpy = spyOn(globalThis, 'fetch')
afterAll(() => fetchSpy.mockRestore())
afterEach(() => { fetchSpy.mockReset() })
const answerWith = (reply: () => Response) => fetchSpy.mockImplementation((async () => reply()) as unknown as typeof fetch)

test('reads entries and decodes entities', () => {
  const feed = `<feed><title>arXiv Query</title><entry><id>http://arxiv.org/abs/2501.15067v1</id><title>R&amp;D for
    &lt;RAG&gt;</title><summary> First
  line. </summary><published>2025-01-25T04:18:08Z</published></entry></feed>`
  expect(parseArxiv(feed)).toEqual([{ id: '2501.15067v1', url: 'https://arxiv.org/abs/2501.15067v1', title: 'R&D for <RAG>', summary: 'First line.', year: '2025' }])
  expect(parseArxiv('<feed></feed>')).toEqual([])
})

test('sends only a few plain words', () => {
  expect(buildArxivQuery('graph-based "retrieval" (survey)')).toBe(
    '(ti:graph AND ti:based AND ti:retrieval AND ti:survey) OR (all:graph AND all:based AND all:retrieval AND all:survey)',
  )
  expect(buildArxivQuery('a b c d e f g h i j k').match(/all:/g)).toHaveLength(8)
})

test('knows an arXiv id from anything else', () => {
  for (const id of ['2005.11401', '2005.11401v4', '0704.0001', 'cs/0112017v1', 'math.GT/0309136']) expect(isArxivId(id)).toBe(true)
  for (const id of ['', '../etc', '2005.11401/../x', '2005.11401?x=1', '@evil.example', '2005.11401\n']) expect(isArxivId(id)).toBe(false)
})

test('downloads only from arXiv, without following a redirect', async () => {
  answerWith(() => new Response('%PDF-1.7'))
  expect(new TextDecoder().decode(await downloadArxivPdf('2005.11401v4', 100))).toBe('%PDF-1.7')
  const [url, init] = fetchSpy.mock.calls[0]!
  expect([url, init?.redirect]).toEqual(['https://arxiv.org/pdf/2005.11401v4', 'error'])
  await expect(downloadArxivPdf('../x', 100)).rejects.toThrow(ArxivError)
  expect(fetchSpy).toHaveBeenCalledTimes(1)
})

test('refuses files that are too large, missing or not a PDF', async () => {
  answerWith(() => new Response('%PDF-' + 'x'.repeat(200)))
  await expect(downloadArxivPdf('2005.11401', 100)).rejects.toThrow('too large')
  answerWith(() => new Response('gone', { status: 404 }))
  await expect(downloadArxivPdf('2005.11401', 100)).rejects.toThrow('404')
  answerWith(() => new Response('<html>Wait</html>'))
  await expect(downloadArxivPdf('2005.11401', 100)).rejects.toThrow('PDF')
})
