import { expect, test } from 'bun:test'
import { partsOf } from '../src/paper-parts'

const read = (...sections: (string | null)[]) => partsOf(sections)

test('reads the usual headings, and a method that has the name of the system', () => {
  expect(read('Title and authors', 'Abstract', '1 Introduction', '2 Related Work', '4 CRAG › 4.2 Retrieval Evaluator', '5 Experiments › 5.2 Baselines', '6 Conclusion & Limitation', 'References', 'A Task Prompts'))
    .toEqual([null, 'abstract', 'introduction', null, 'method', 'results', 'limitations', null, null])
})

test('a word such as evaluation can also name a method', () => {
  expect(read('1 Introduction', '3 Evaluation Strategies', '4 The WikiEval Dataset', '5 Experiments')).toEqual(['introduction', 'method', 'method', 'results'])
  expect(read('3 Methods › 3.3 Criteria for Evaluating Global Sensemaking', '4 Analysis › 4.1 Experiment 1', '5 Results')).toEqual(['method', 'results', 'results'])
})

test('experiments that are named after their task are results, once the first one has begun', () => {
  expect(read('2 ReAct', '3 Knowledge Tasks › 3.1 Setup', '3 Knowledge Tasks › 3.2 Methods', '3 Knowledge Tasks › 3.3 Results and Discussion', '4 Decision Making Tasks', '6 Discussion'))
    .toEqual(['method', 'results', 'method', 'results', 'results', 'limitations'])
})

test('nothing after the references or in an appendix belongs to a part', () => {
  expect(read('5 Results', 'References', 'A.1 Results', '7 Appendix › 7.1 Experimental Data Details')).toEqual(['results', null, null, null])
  expect(read('5 Results', 'B Ablation Study › B.1 Methodology', '6 Conclusion')).toEqual(['results', null, 'limitations'])
})

test('an experiment about an architecture is a result', () => {
  expect(read('2 Answering › 2.3 Results', '4 Why › 4.1 Effect of Model Architecture')).toEqual(['results', 'results'])
})

test('a paper without headings has no parts', () => {
  expect(read(null, null)).toEqual([null, null])
})
