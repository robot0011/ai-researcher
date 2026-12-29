import type { Question } from './score'

// "library" is for trying ideas: 50 questions written from random passages of all 20 papers.
// "cross" asks about results that several papers report, to compare RAG with the graph.
// "graph" has questions made for a graph: lists over all papers (wide) and facts found through
// another paper (chain). "graph-final" has the same kinds and is only for the last measurement.
// "lists" asks which papers do something, in a library of 20 or 50 papers. eval/lists.ts scores how complete each list is.
// "parts" asks for the same kind of detail from three papers, to measure splitting a question into searches.
// "fresh" compares Quick with the agent on facts, and was written before either answered it.
// "dev" is the older set, about three papers. "final" is only for the last measurement,
// because choosing ideas by it would make its score too high.
const FILES = {
  library: ['dataset-library.json'],
  cross: ['dataset-cross.json'],
  graph: ['dataset-graph.json'],
  'graph-final': ['dataset-graph-final.json'],
  lists: ['dataset-lists.json'],
  parts: ['dataset-parts.json'],
  fresh: ['dataset-fresh.json'],
  dev: ['dataset.json', 'dataset-multi.json'],
  final: ['dataset-final.json'],
}

export type QuestionSet = keyof typeof FILES

const name = process.env.EVAL_SET || 'library'
if (!(name in FILES)) throw new Error(`EVAL_SET must be one of ${Object.keys(FILES).join(', ')}, not ${name}`)
export const questionSet = name as QuestionSet

export async function loadQuestions(set: QuestionSet = questionSet): Promise<Question[]> {
  const files = await Promise.all(FILES[set].map((file) => Bun.file(new URL(file, import.meta.url)).json()))
  return files.flat()
}

export const resultFile = (file: string) => Bun.file(new URL(`results/${questionSet === 'dev' ? '' : `${questionSet}-`}${file}`, import.meta.url))
