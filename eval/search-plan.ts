// Asks the real model which questions need the graph. Calls OpenRouter (about $0.01), but needs no database.
// The questions kept for the last measurement are not used here.
import { generate } from '../api/src/llm'
import { planSearch } from '../api/src/search-plan'
import { loadQuestions } from './questions'

const AT_ONCE = 8
const questions = [...(await loadQuestions('library')), ...(await loadQuestions('graph'))]
// What a question needs was decided when it was written, before any answer: its name says so.
const needsGraph = (id: string) => /^(wide|chain)-/.test(id) || id === 'none-63'

let spent = 0
const results: { id: string; right: boolean }[] = []
for (let i = 0; i < questions.length; i += AT_ONCE) {
  await Promise.all(questions.slice(i, i + AT_ONCE).map(async (q) => {
    const plan = await planSearch({ question: q.question, generate: (system, user) => generate('plan-search', system, user, { json: true }) })
    spent += plan.cost
    const right = (plan.kind !== 'text') === needsGraph(q.id)
    results.push({ id: q.id, right })
    const links = plan.links.map((l) => `${l.name} ${l.relation ?? '(any)'}`).join(' + ')
    if (!right || needsGraph(q.id)) console.log(`${right ? 'right' : 'WRONG'} ${q.id} ${plan.kind} ${links}`)
  }))
}
for (const graph of [false, true]) {
  const group = results.filter((r) => needsGraph(r.id) === graph)
  console.log(`${graph ? 'needs the graph' : 'text is enough'}: ${group.filter((r) => r.right).length} of ${group.length} right`)
}
console.log(`$${spent.toFixed(4)}`)
