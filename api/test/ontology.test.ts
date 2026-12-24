import { expect, test } from 'bun:test'
import { type KnownEntity, RELATIONS, buildPrompt, addSetup, checkFindings, entityKey, matchToKnown, parseKnowledge, placeInLibrary, resolveNames, searchKeys, toKey, withoutVagueNames } from '../src/ontology'

const passages = [{ uid: 'p_c0', page: 1, text: 'one' }, { uid: 'p_c1', page: 7, text: 'On PopQA, Self-RAG reaches 54.9% and RAG 40.3%. HOTPOTQA is harder.' }]
const parse = (reply: unknown) => parseKnowledge(JSON.stringify(reply), passages)

test('reads entities, relations and a structured finding', () => {
  const { entities, relations, findings } = parse({
    entities: [{ name: 'Self-RAG', kind: 'method', description: 'Reflects' }, { name: 'Retrieval-Augmented Generation (RAG)', kind: 'method' }],
    relations: [{ source: 'Self-RAG', type: 'IS_A', target: 'Retrieval-Augmented Generation' }],
    findings: [{ kind: 'result', claim: 'It wins', passage: 2, subject: 'Self-RAG', compared_with: ['RAG'], datasets: ['PopQA'], metrics: [{ name: 'accuracy', value: 54.9 }] }],
  })
  expect(entities.map(({ name, kind }) => [name, kind])).toEqual([
    ['Self-RAG', 'method'], ['Retrieval-Augmented Generation (RAG)', 'method'], ['PopQA', 'dataset'],
  ])
  const rag = entityKey('Retrieval-Augmented Generation')
  expect(relations).toEqual([
    { source: 'selfrag', type: 'IS_A', target: rag },
    { source: 'selfrag', type: 'COMPARED_WITH', target: rag },
    { source: 'selfrag', type: 'EVALUATED_ON', target: 'popqa' },
  ])
  expect(findings).toEqual([{
    kind: 'result', claim: 'It wins', evidence: passages[1]!, subject: 'selfrag', comparedWith: [rag], datasets: ['popqa'],
    metrics: [{ name: 'accuracy', value: '54.9' }],
  }])
})

test('drops relations the semantic model does not allow', () => {
  const { relations } = parse({
    entities: [{ name: 'HotpotQA', kind: 'dataset' }, { name: 'ReAct', kind: 'method' }, { name: 'Question answering', kind: 'task' }],
    relations: [
      { source: 'HotpotQA', type: 'SOLVES', target: 'ReAct' },
      { source: 'ReAct', type: 'is better than', target: 'HotpotQA' },
      { source: 'ReAct', type: 'IS_A', target: 'Question answering' },
      { source: 'ReAct', type: 'IS_A', target: 'ReAct' },
      { source: 'ReAct', type: 'SOLVES', target: 'Question answering' },
    ],
  })
  expect(relations).toEqual([{ source: 'react', type: 'SOLVES', target: 'questionanswering' }])
})

test('drops entities of an unknown kind and findings without a real passage or claim', () => {
  const reply = parse({
    entities: [{ name: 'Alice', kind: 'person' }, { name: '', kind: 'method' }],
    findings: [{ claim: 'Invented', passage: 3 }, { claim: '', passage: 1 }, { claim: 'Real', passage: 1, kind: 'rumour' }],
  })
  expect(reply.entities).toEqual([])
  expect(reply.findings.map((f) => [f.claim, f.kind, f.subject])).toEqual([['Real', 'claim', null]])
})

test('a name that findings are tested on is a dataset, whatever else it was called', () => {
  const { entities } = parse({
    entities: [{ name: 'HotpotQA', kind: 'concept' }],
    findings: [{ claim: 'Tested', passage: 2, datasets: ['HOTPOTQA'] }],
  })
  expect(entities.map((e) => e.kind)).toEqual(['dataset'])
})

test('reports unreadable output instead of returning an empty graph', () => {
  expect(() => parseKnowledge('Sorry, I cannot do that.', passages)).toThrow('valid JSON')
})

test('gives papers one key for an abbreviation and its long name', () => {
  const long = parse({ entities: [{ name: 'Retrieval-Augmented Generation (RAG)', kind: 'method' }] })
  const short = parse({ entities: [{ name: 'RAG', kind: 'method' }], findings: [{ claim: 'Works', passage: 1, subject: 'RAG' }] })
  const [, second] = resolveNames([long, short])
  expect(second!.entities.map((e) => e.key)).toEqual([entityKey('Retrieval-Augmented Generation')])
  expect(second!.findings[0]!.subject).toBe(entityKey('Retrieval-Augmented Generation'))
})

test('leaves an abbreviation alone when it stands for two names or does not fit the name', () => {
  const reply = parse({ entities: [
    { name: 'Chain of Thought (CoT)', kind: 'method' }, { name: 'Circle of Trust (CoT)', kind: 'method' },
    { name: 'CoT', kind: 'method' }, { name: 'HotpotQA (distractor)', kind: 'dataset' }, { name: 'distractor', kind: 'concept' },
  ] })
  const [resolved] = resolveNames([reply])
  expect(resolved!.entities.map((e) => e.key)).toEqual(expect.arrayContaining(['cot', 'distractor']))
})

test('ignores plural forms but keeps different names apart', () => {
  expect(entityKey('Large Language Models')).toBe(entityKey('large language model'))
  expect(entityKey('GPT-3')).not.toBe(entityKey('GPT-3.5'))
})

test('the prompt names every relation the model may write, and none that code derives', () => {
  const prompt = buildPrompt()
  for (const [name, relation] of Object.entries(RELATIONS)) expect(prompt.includes(`"${name}"`)).toBe(!('derived' in relation))
})

test('drops datasets, comparisons and numbers that the passage does not mention', () => {
  const { findings } = parse({ findings: [{
    claim: 'It wins', passage: 2, subject: 'Our method', compared_with: ['RAG', 'GPT-4', 'QA'], datasets: ['PopQA', 'TriviaQA'],
    metrics: [{ name: 'accuracy', value: '54.9%' }, { name: 'accuracy', value: '4.9' }, { name: 'F1', value: '61.0' }, { name: 'quality', value: 'better' }],
  }] })
  expect(findings[0]).toMatchObject({ subject: 'ourmethod', comparedWith: ['rag'], datasets: ['popqa'], metrics: [{ name: 'accuracy', value: '54.9%' }] })
})

test('finds a name in the passage by its abbreviation and across a line break', () => {
  const evidence = [{ uid: 'p_c0', page: 1, text: 'DPR beats BM25 on NQ and on Curated- TREC.' }]
  const { findings } = parseKnowledge(JSON.stringify({
    entities: [{ name: 'Natural Questions (NQ)', kind: 'dataset' }],
    findings: [{ claim: 'It wins', passage: 1, subject: 'DPR', compared_with: ['BM25'], datasets: ['Natural Questions', 'CuratedTREC'] }],
  }), evidence)
  expect(findings[0]).toMatchObject({ comparedWith: ['bm25'], datasets: ['naturalquestion', 'curatedtrec'] })
})

test('reads abbreviations before the long name, inside a name and as one word of a name', () => {
  const names = (...list: string[]) => parse({ entities: list.map((name) => ({ name, kind: 'task' })) })
  const [first, second] = resolveNames([names('Question Answering (QA)', 'Chain-of-Thought (CoT) prompting'), names('Open-domain QA', 'Chain-of-Thought prompting')])
  expect(first!.entities.map((e) => e.key)).toEqual(['questionanswering', 'chainofthoughtprompting'])
  expect(second!.entities.map((e) => e.key)).toEqual(['opendomainquestionanswering', 'chainofthoughtprompting'])
  const [reversed] = resolveNames([names('CoT (Chain-of-Thought)', 'Chain-of-Thought')])
  expect(reversed!.entities).toHaveLength(1)
})

const paper = () => parse({
  entities: [{ name: 'Self-RAG', kind: 'method', description: 'Reflects' }, { name: 'HotpotQA', kind: 'dataset' }, { name: 'Unused', kind: 'method' }],
  relations: [{ source: 'Self-RAG', type: 'USES', target: 'Unused' }, { source: 'Self-RAG', type: 'IS_A', target: 'Unused' }],
  findings: [{ claim: 'It wins', passage: 2, subject: 'Self-RAG' }],
})

test('places what the findings are about under the families and tasks of the library', async () => {
  let asked = ''
  const placed = await placeInLibrary('A paper', paper(), { families: ['Retrieval-augmented generation'], tasks: [] }, async (_, user) => {
    asked = user
    return JSON.stringify({ places: [{ item: 1, family: 'retrieval-augmented generation', task: 'Question answering' }, { item: 9, family: 'Invented' }] })
  })
  expect(asked).toContain('Retrieval-augmented generation')
  expect(asked).toContain('Self-RAG')
  expect(asked).not.toContain('HotpotQA')
  expect(asked).not.toContain('Unused')
  expect(placed.graph.relations).toEqual([
    { source: 'selfrag', type: 'USES', target: 'unused' },
    { source: 'selfrag', type: 'IS_A', target: 'retrievalaugmentedgeneration' },
    { source: 'selfrag', type: 'SOLVES', target: 'questionanswering' },
  ])
  expect(placed.vocabulary).toEqual({ families: ['Retrieval-augmented generation'], tasks: ['Question answering'] })
})

test('does not place an entity under itself and accepts that nothing fits', async () => {
  const { graph, vocabulary } = await placeInLibrary('A paper', paper(), { families: [], tasks: [] }, async () =>
    JSON.stringify({ places: [{ item: 1, family: 'Self-RAG', task: null }] }))
  expect(graph.relations.map((r) => r.type)).toEqual(['USES'])
  expect(vocabulary).toEqual({ families: [], tasks: [] })
})

const keysOf = (...papers: string[][]) =>
  resolveNames(papers.map((names) => parse({ entities: names.map((name) => ({ name, kind: 'method' })) }))).map((p) => p.entities.map((e) => e.key))

test.each([
  ['a general last word', ['Legal', 'Legal dataset']],
  ['two endings of one long name', ['Dense Passage Retrieval (DPR)', 'Dense Passage Retriever (DPR)', 'DPR']],
  ['a long name with a general last word', ['Chain-of-Thought (CoT)', 'Chain-of-Thought Prompting (CoT)', 'CoT']],
  ['two long names of one long abbreviation', ['Open Retrieval Question Answering (ORQA)', 'Optimized Retrieval for Question Answering (ORQA)', 'ORQA']],
  ['two spellings', ['Dialog Response Generation', 'Dialogue Response Generation']],
])('names that differ in %s are one entity, in one paper or in several', (_, names) => {
  expect(new Set(keysOf(names)[0]).size).toBe(1)
  expect(new Set(keysOf(...names.map((name) => [name])).flat()).size).toBe(1)
})

test('reads an abbreviation that is joined to another word', () => {
  const [keys] = keysOf(['Retrieval-Augmented Generation (RAG)', 'NaiveRAG', 'Naive RAG'])
  expect(new Set(keys).size).toBe(2)
})

test('keeps variants and parts of a system apart', () => {
  const names = ['Self-RAG', 'Self-RAG 7B', 'RAG-Sequence', 'RAG-Token', 'Retrieval-Augmented Generation (RAG)', 'GPT-3', 'GPT-3.5', 'BERT-base', 'Dense retrieval', 'Few-shot prompting']
  expect(new Set(keysOf(names)[0]).size).toBe(names.length)
})

const checkable = () => parse({
  entities: [{ name: 'Self-RAG', kind: 'method', description: 'Reflects' }, { name: 'Retrieval-Augmented Generation (RAG)', kind: 'method' }],
  relations: [{ source: 'Self-RAG', type: 'IS_A', target: 'RAG' }],
  findings: [
    { claim: 'Self-RAG beats RAG', kind: 'result', passage: 2, subject: 'RAG' },
    { claim: 'Nothing says this', passage: 1, subject: 'Self-RAG' },
    { claim: 'The quote is invented', passage: 2, subject: 'Self-RAG' },
    { claim: 'Forgotten', passage: 2, subject: 'Self-RAG' },
  ],
})

test('the checker corrects findings and drops those without a real quote from their passage', async () => {
  let asked = ''
  const checked = await checkFindings('A paper', checkable(), async (_, user) => {
    asked = user
    return JSON.stringify({ checks: [
      { item: 1, quote: 'On PopQA, Self-RAG reaches 54.9% and RAG 40.3%', subject: 'Self-RAG', compared_with: ['RAG', 'GPT-4'], datasets: ['PopQA'], metrics: [{ name: 'accuracy', value: '54.9%' }] },
      { item: 2, quote: null },
      { item: 3, quote: 'Self-RAG is the best of all', subject: 'Self-RAG' },
    ] })
  })
  expect(asked).toContain('Self-RAG beats RAG')
  expect(asked).toContain('HOTPOTQA is harder')
  const rag = entityKey('Retrieval-Augmented Generation')
  expect(checked.findings).toEqual([{
    kind: 'result', claim: 'Self-RAG beats RAG', evidence: passages[1]!, subject: 'selfrag', comparedWith: [rag], datasets: ['popqa'],
    metrics: [{ name: 'accuracy', value: '54.9%' }],
  }])
  expect(checked.relations).toEqual([
    { source: 'selfrag', type: 'IS_A', target: rag },
    { source: 'selfrag', type: 'COMPARED_WITH', target: rag },
    { source: 'selfrag', type: 'EVALUATED_ON', target: 'popqa' },
  ])
})

const setupPassages = [
  { uid: 'p_c0', page: 2, text: 'TriviaQA was made by others.' },
  { uid: 'p_c1', page: 6, text: 'We evaluate on TriviaQA (Joshi et al., 2017) and Pop-\nQA. Our retriever is BM25.' },
]
const searcher = () => parse({ entities: [{ name: 'Searcher', kind: 'method' }, { name: 'Self-RAG', kind: 'method' }] })

test('adds the datasets and parts of a paper, each with the passage that holds the quote', async () => {
  let asked = ''
  const { relations, entities } = await addSetup('A paper', searcher(), setupPassages, async (_, user) => {
    asked = user
    return JSON.stringify({
      method: 'Searcher',
      datasets: [
        { name: 'TriviaQA', quote: 'We evaluate on TriviaQA' },
        { name: 'PopQA', quote: 'evaluate on TriviaQA (Joshi et al., 2017) and PopQA' },
        { name: 'FEVER', quote: 'We evaluate on FEVER' },
        { name: 'WebShop', quote: 'We evaluate on TriviaQA' },
        { name: 'TriviaQA', quote: null },
      ],
      retrievers: [{ name: 'BM25', quote: 'Our retriever is BM25' }],
      parts: [
        { name: 'Searcher', kind: 'method', quote: 'Our retriever is BM25' },
        { name: 'BM25', kind: 'person', quote: 'Our retriever is BM25' },
      ],
    })
  })
  expect(asked).toContain('- Self-RAG')
  expect(asked).toContain('TriviaQA was made by others.')
  expect(relations).toEqual([
    { source: 'searcher', type: 'EVALUATED_ON', target: 'triviaqa', evidence: 'p_c1' },
    { source: 'searcher', type: 'EVALUATED_ON', target: 'popqa', evidence: 'p_c1' },
    { source: 'searcher', type: 'USES', target: 'bm25', evidence: 'p_c1' },
  ])
  expect(entities.map((e) => [e.name, e.kind])).toEqual([['Searcher', 'method'], ['Self-RAG', 'method'], ['TriviaQA', 'dataset'], ['PopQA', 'dataset'], ['BM25', 'method']])
})

test('accepts a shortened quote only if all of it is in the paper, and names that a line break or a dot splits', async () => {
  const pages = [{ uid: 'p_c0', page: 1, text: 'We report additional experiments.' }, { uid: 'p_c1', page: 13, text: 'GSM8K StrategyQA IO 51 73. We run on GPT- J and GPT-3.5 here.' }]
  const { relations } = await addSetup('A paper', searcher(), pages, async () => JSON.stringify({
    method: 'Searcher',
    datasets: [{ name: 'GSM8K', quote: 'additional experiments... GSM8K StrategyQA' }, { name: 'StrategyQA', quote: 'made up words... GSM8K StrategyQA' }],
    parts: [{ name: 'GPT-J', kind: 'model', quote: 'We run on GPT- J' }, { name: 'GPT-3.5', kind: 'model', quote: 'and GPT-3.5 here' }],
  }))
  expect(relations.map((r) => [r.target, r.evidence])).toEqual([['gsm8k', 'p_c1'], ['gptj', 'p_c1'], ['gpt35', 'p_c1']])
})

test('a paper without a method of its own adds nothing, and a reply without lists is a failure', async () => {
  const graph = searcher()
  expect(await addSetup('A paper', graph, setupPassages, async () => '{"method": null, "datasets": [{"name": "TriviaQA", "quote": "We evaluate on TriviaQA"}], "parts": []}')).toEqual(graph)
  await expect(addSetup('A paper', graph, setupPassages, async () => '{"method": "Searcher"}')).rejects.toThrow('experiments')
})

test('a checker reply without checks is a failure, not an empty graph', async () => {
  await expect(checkFindings('A paper', checkable(), async () => '{}')).rejects.toThrow('check')
})

test('ignores accents, also the dotless i that PDFs give for "naïve"', () => {
  expect(entityKey('Na\u0131\u0308ve RAG')).toBe(entityKey('Naive RAG'))
  expect(entityKey('Naïve RAG')).toBe(entityKey('Naive RAG'))
})

test('gives one key to spellings of the same name, and different keys to different names', () => {
  expect(toKey('MS-MARCO')).toBe(toKey('MSMARCO'))
  expect(toKey('Natural Questions (NQ)')).toBe(toKey('Natural questions'))
  expect(toKey('C++')).not.toBe(toKey('C'))
  expect(toKey('HumanEval Rust')).not.toBe(toKey('HumanEval'))
})

const known = (name: string, more: Partial<KnownEntity> = {}): KnownEntity => ({ key: entityKey(name), names: [name], family: false, ...more })
const named = (...names: string[]) => parse({ entities: names.map((name) => ({ name, kind: 'method' })) })

test('a new paper uses the key that the library already has, whichever name it was stored under', () => {
  const { graph, merges } = matchToKnown(named('Retrieval-Augmented Generation (RAG)'), [known('RAG')])
  expect(graph.entities.map((e) => e.key)).toEqual(['rag'])
  expect(merges).toEqual([])
})

test('a paper that explains an abbreviation joins two entities that were stored apart', () => {
  const { graph, merges } = matchToKnown(named('Retrieval-Augmented Generation (RAG)'), [known('RAG'), known('Retrieval-Augmented Generation')])
  expect(graph.entities.map((e) => e.key)).toEqual(['rag'])
  expect(merges).toEqual([{ from: 'retrievalaugmentedgeneration', to: 'rag' }])
})

test('a system named after its family stays apart from the family, in either order', () => {
  const family = known('retrieval-augmented language model', { family: true })
  const realm = 'Retrieval-Augmented Language Model (REALM)'
  expect(matchToKnown(named(realm), [family]).graph.entities.map((e) => e.key)).toEqual(['realm'])
  const stored = known('REALM', { names: [realm] })
  expect(matchToKnown(named('REALM'), [stored, family])).toMatchObject({ graph: { entities: [{ key: 'realm' }] }, merges: [] })
  // RAG is nothing but the initials of its family, so that is one thing.
  const rag = known('retrieval-augmented generation', { family: true })
  expect(matchToKnown(named('Retrieval-Augmented Generation (RAG)'), [rag]).graph.entities.map((e) => e.key)).toEqual([rag.key])
})

test('an entity is found by all its names, and keeps the names of every spelling', () => {
  const [entity] = named('Dense Passage Retriever (DPR)', 'DPR').entities
  expect(entity!.names).toEqual(['Dense Passage Retriever (DPR)', 'DPR'])
  expect(searchKeys(entity!).sort()).toEqual(['densepassageretriever', 'dpr'])
})

test('a model can belong to a family, which is stored as a method', () => {
  const { relations } = parse({
    entities: [{ name: 'GPT-3', kind: 'model' }, { name: 'Language model', kind: 'method' }],
    relations: [{ source: 'GPT-3', type: 'IS_A', target: 'Language model' }],
  })
  expect(relations).toHaveLength(1)
})

test('drops names that mean nothing outside their paper, and keeps the findings', () => {
  const vague = ['16k', '8k context window size', 'our model', 'other masking strategies', 'strong baseline approaches', 'conventional RAG baseline', 'Prior state of the art', 'models']
  const real = ['Best-of-N sampling', 'T5-11B', '3D convolution', 'Language model', 'Self-RAG']
  const graph = parse({
    entities: [...vague, ...real].map((name) => ({ name, kind: 'method' })).concat({ name: 'Our dataset of 2k', kind: 'dataset' }),
    relations: [{ source: 'Self-RAG', type: 'USES', target: 'our model' }],
    findings: [{ claim: 'It wins', passage: 2, subject: 'our model', compared_with: ['RAG'] }],
  })
  const { entities, relations, findings } = withoutVagueNames(graph)
  expect(entities.map((e) => e.name).sort()).toEqual([...real, 'Our dataset of 2k', 'RAG'].sort())
  expect(relations).toEqual([])
  expect(findings).toMatchObject([{ claim: 'It wins', subject: null, comparedWith: ['rag'] }])
})
