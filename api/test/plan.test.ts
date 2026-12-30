import { expect, test } from 'bun:test'
import type { FoundSource } from '../src/agent'
import { LLMError } from '../src/llm'
import { type PlanStep, findProblem, makePlan, needsApproval } from '../src/plan'
import { type RunOptions, answerPrompt, runPlan } from '../src/plan-run'

const papers = [{ uid: 'a', title: 'Alpha' }, { uid: 'b', title: 'Beta <b>' }, { uid: 'c', title: 'Gamma' }]

const plan = (options: { mayAsk?: boolean; mayUseWeb?: boolean }, ...replies: object[]) => {
  const seen: { system: string; user: string }[] = []
  const run = makePlan({
    question: 'Q?', papers, mayAsk: true, mayUseWeb: true, ...options,
    generate: async (system, user) => {
      seen.push({ system, user })
      return { text: JSON.stringify(replies.shift()), cost: 0.001 }
    },
  })
  return { run, seen }
}

const step = (id: string, kind: PlanStep['do'], more: Partial<PlanStep> = {}): PlanStep => ({ id, do: kind, query: `find ${id}`, paper_uid: null, from: null, ...more })

test('a plan names papers by id and links steps', async () => {
  const { run, seen } = plan({}, { language: 'English', steps: [
    { do: 'check_all', query: 'tests on X' }, { do: 'search_each', query: 'batch size', step: 1 }, { do: 'search', query: 'size', paper: 2 }, { do: 'web', query: 'newest X' },
  ] })
  const made = await run
  expect(made).toMatchObject({ language: 'English', cost: 0.001, ask: null })
  expect(made.steps.map((s) => [s.id, s.do, s.paper_uid, s.from])).toEqual([['s1', 'check_all', null, null], ['s2', 'search_each', null, 's1'], ['s3', 'search', 'b', null], ['s4', 'web', null, null]])
  expect(seen[0]!.user).toContain('2. Beta &lt;b>')
})

test('a plan that cannot be used is asked for once more, and then fails', async () => {
  const bad = { language: 'English', steps: [{ do: 'search_each', query: 'size', step: 1 }] }
  const good = { language: 'English', steps: [{ do: 'search', query: 'size' }] }
  expect((await plan({}, bad, good).run).cost).toBe(0.002)
  await expect(plan({}, bad, { language: 'English', steps: [] }).run).rejects.toBeInstanceOf(LLMError)
})

test('the web is not offered when it may not be used, and is refused if planned anyway', async () => {
  const web = { language: 'English', steps: [{ do: 'web', query: 'secret words' }, { do: 'search', query: 'words' }] }
  const { run, seen } = plan({ mayUseWeb: false }, web)
  expect((await run).steps.map((s) => s.do)).toEqual(['search'])
  expect(seen[0]!.system).not.toContain('"web"')
})

test('asks the user only when it may', async () => {
  const ask = { language: 'English', steps: [{ do: 'search', query: 'size' }], ask: { question: 'Which one?', options: ['Alpha', 'Beta'] } }
  expect((await plan({}, ask).run).ask).toEqual({ question: 'Which one?', options: ['Alpha', 'Beta'] })
  expect((await plan({ mayAsk: false }, ask).run).ask).toBeNull()
})

test('code decides what needs approval: the web, and many papers at OpenRouter', () => {
  const many = Array.from({ length: 11 }, (_, i) => ({ uid: `p${i}`, title: `P${i}` }))
  expect(needsApproval([step('s1', 'search')], papers, true)).toBe(false)
  expect(needsApproval([step('s1', 'check_all')], papers, true)).toBe(false)
  expect(needsApproval([step('s1', 'check_all')], many, true)).toBe(true)
  expect(needsApproval([step('s1', 'check_all')], many, false)).toBe(false)
  expect(needsApproval([step('s1', 'web')], papers, false)).toBe(true)
})

test('an edited plan is checked again', () => {
  expect(findProblem([step('s1', 'check_all'), step('s2', 'search_each', { from: 's1' })], papers)).toBeNull()
  expect(findProblem([], papers)).toContain('at least one step')
  expect(findProblem([step('s1', 'search', { paper_uid: 'other library' })], papers)).toContain('not in this library')
  expect(findProblem([step('s2', 'search_each', { from: 's1' })], papers)).toContain('needs a step')
  expect(findProblem([step('s1', 'search', { query: ' ' })], papers)).toContain('no text')
  expect(findProblem([step('s1', 'search'), step('s1', 'search')], papers)).toContain('twice')
  expect(findProblem(Array.from({ length: 9 }, (_, i) => step(`s${i}`, 'search')), papers)).toContain('at most')
})

test('the answer speaks of years only when the question does', () => {
  expect(answerPrompt('English', 'Which papers from 2026 use a robot?')).toContain('the years were not checked')
  expect(answerPrompt('English', 'Which robots does each paper use?')).not.toContain('years')
})

const passage = (paperUid: string, text: string): FoundSource => ({ id: `${paperUid}:${text}`, title: papers.find((p) => p.uid === paperUid)!.title, text, page: 1, paperUid })

const collect = async (steps: PlanStep[], more: Partial<RunOptions> = {}) => {
  const written: string[] = []
  const events = await Array.fromAsync(runPlan({
    question: 'Q?', language: 'Indonesian', steps, papers, maxCost: 1,
    search: async (query, paperUid) => [passage(paperUid ?? 'a', query)],
    openEach: async () => async (paperUid) => [passage(paperUid, `about ${paperUid}`)],
    searchWeb: async () => ({ sources: [{ id: 'web:x', title: 'Site', text: 'news', url: 'https://x.example' }], cost: 0.007 }),
    generate: async (name, _, user) => {
      if (name === 'check-paper') return { text: JSON.stringify({ fits: !user.includes('Beta'), sources: [1], why: user.includes('Beta') ? 'Not mentioned' : 'It has 99 of them' }), cost: 0.001 }
      if (name === 'review-sources') return { text: '{"missing": []}', cost: 0.001 }
      written.push(user)
      return { text: 'Done [1]. Invented [99].', cost: 0.001 }
    },
    ...more,
  }))
  const answer = events.at(-1)!
  if (answer.type !== 'answer') throw new Error('no answer')
  return { events, answer, written: written.join() }
}

test('checks every paper, then looks inside only the ones that fit', async () => {
  const searched: (string | null)[] = []
  const { answer, events, written } = await collect([step('s1', 'check_all'), step('s2', 'search_each', { from: 's1' })], {
    search: async (query, paperUid) => {
      searched.push(paperUid)
      return [passage(paperUid ?? 'a', query)]
    },
  })
  expect(searched.sort()).toEqual(['a', 'c'])
  expect(events.filter((e) => e.type === 'results').flatMap((e) => e.results)[0]).toMatchObject({ id: 's1', found: 2 })
  expect(written).toContain('Write in Indonesian')
  // Code writes the table, so every paper is in it. A reason with a number that no passage has is left out.
  expect(answer.content).toBe('Done [1]. Invented.\n\n| Paper | find s1 | Why |\n| --- | --- | --- |\n| **Alpha** | Yes [1] | – |\n| **Beta <b>** | Not found | Not mentioned |\n| **Gamma** | Yes [2] | – |')
  expect(answer.sources).toHaveLength(2)
  expect(written).toContain('Do not fit: Beta')
  expect(answer.cost).toBeCloseTo(0.005)
})

test('a paper fits only with a passage that shows it, and one that could not be checked is named', async () => {
  const { events, written } = await collect([step('s1', 'check_all')], {
    generate: async (name, _, user) => {
      if (name === 'review-sources') return { text: '{"missing": []}', cost: 0 }
      if (name !== 'check-paper') return { text: `Done.${user}`, cost: 0 }
      if (user.includes('Gamma')) throw new LLMError('broken')
      return { text: '{"fits": true, "sources": [7]}', cost: 0 }
    },
  })
  const [result] = events.filter((e) => e.type === 'results').flatMap((e) => e.results)
  expect(result).toMatchObject({ found: 0 })
  expect(result!.error).toContain('1 of 3 papers could not be checked')
  expect(written).toBe('')
})

test('a paper whose check took too long is named, and not waited for again and again', async () => {
  let asked = 0
  const { events } = await collect([step('s1', 'check_all')], {
    generate: async (name, _, user) => {
      if (name === 'check-paper' && user.includes('Gamma')) {
        asked++
        throw new LLMError('No answer in time', { cause: new DOMException('late', 'TimeoutError') })
      }
      return { text: name === 'check-paper' ? '{"fits": true, "sources": [1]}' : name === 'review-sources' ? '{"missing": []}' : 'Done [1].', cost: 0 }
    },
  })
  const [result] = events.filter((e) => e.type === 'results').flatMap((e) => e.results)
  expect(result).toMatchObject({ found: 2 })
  expect(result!.error).toContain('1 of 3 papers could not be checked')
  expect(asked).toBe(2)
})

test('a paper whose check was refused is checked again', async () => {
  let refused = 0
  const { events } = await collect([step('s1', 'check_all')], {
    generate: async (name, _, user) => {
      if (name === 'check-paper' && user.includes('Gamma') && refused++ < 2) throw new LLMError('too many at once')
      return { text: name === 'check-paper' ? '{"fits": true, "sources": [1]}' : name === 'review-sources' ? '{"missing": []}' : 'Done [1].', cost: 0 }
    },
  })
  const [result] = events.filter((e) => e.type === 'results').flatMap((e) => e.results)
  expect(result).toMatchObject({ found: 3, error: undefined })
})

test('a failed web search is shown and the rest goes on', async () => {
  const { events, answer, written } = await collect([step('s1', 'web'), step('s2', 'search')], { searchWeb: async () => { throw new LLMError('no web') } })
  expect(events.filter((e) => e.type === 'results').flatMap((e) => e.results).find((r) => r.id === 's1')!.error).toContain('no web')
  expect(written).toContain('failed')
  expect(answer.sources).toHaveLength(1)
})

test('a missing part is searched once more, never on the web', async () => {
  const queries: string[] = []
  let reviews = 0
  const { events } = await collect([step('s1', 'search')], {
    search: async (query) => {
      queries.push(query)
      return [passage('a', query)]
    },
    searchWeb: async () => { throw new Error('must not run') },
    generate: async (name) => {
      if (name !== 'review-sources') return { text: 'Done [1].', cost: 0 }
      reviews++
      return { text: JSON.stringify({ missing: [{ query: 'the rest', paper: 2, do: 'web' }] }), cost: 0 }
    },
  })
  expect(queries).toEqual(['find s1', 'the rest'])
  expect(reviews).toBe(1)
  expect(events.at(-1)!.type).toBe('answer')
})

test('does not look for missing parts once the cost limit is passed', async () => {
  const { answer } = await collect([step('s1', 'check_all')], { maxCost: 0.002 })
  expect(answer.stopped).toBe('cost')
})
