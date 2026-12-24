// Explains topics with the real model and the real web. Calls OpenRouter ($0.007 for each search) and needs no database.
import { generate } from '../api/src/llm'
import { explainFromWeb } from '../api/src/web'

const TOPICS = [
  ['ROS2 itu apa sih?', 'Indonesian'],
  ['What is speculative decoding?', 'English'],
  ['Apa itu federated learning?', 'Indonesian'],
  ['What is CRISPR used for?', 'English'],
  ['versi ros2 terakhir apa hayo ?', 'Indonesian'],
] as const
const ABOUT_THE_LIBRARY = [
  ['Which of my papers use GPT-4 as a judge?', 'English'],
  ['Paper mana di library ini yang paling baru?', 'Indonesian'],
] as const

let cost = 0
async function explain(question: string, language: string) {
  const started = Date.now()
  const result = await explainFromWeb({ question, language, generate: (system, user) => generate('explain-from-web', system, user, { web: true }) })
  cost += result.cost
  const seconds = ((Date.now() - started) / 1000).toFixed(0)
  console.log(`\n${question}  (${seconds} s, $${result.cost.toFixed(4)})\n  ${result.explanation?.content.replaceAll('\n', ' ') ?? 'NONE'}`)
  for (const s of result.explanation?.sources ?? []) console.log(`  [${s.number}] ${s.title} ${s.url}`)
  return result.explanation
}

let linked = 0
for (const [question, language] of TOPICS) {
  if ((await explain(question, language))?.content.includes('[1]')) linked++
}
let refused = 0
for (const [question, language] of ABOUT_THE_LIBRARY) {
  if (!(await explain(question, language))) refused++
}
console.log(`\n${linked} of ${TOPICS.length} explanations cite a page, ${refused} of ${ABOUT_THE_LIBRARY.length} questions about the library were left alone, $${cost.toFixed(4)}`)
