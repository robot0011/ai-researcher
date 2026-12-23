// Makes a page where a person grades some answers without seeing the mode or the judge's verdict.
import type { Judged } from './judge'
import type { Question } from './score'

const WANTED: Record<string, number> = { wrong: 4, partial: 3, correct: 5 }

const file = (name: string) => Bun.file(new URL(name, import.meta.url))
const questions: Question[] = [...(await file('dataset.json').json()), ...(await file('dataset-multi.json').json())]
const rows: Judged[] = await file('results/judged.json').json()

// A fixed shuffle: the same answers always give the same sheet.
const shuffled = rows.toSorted((a, b) => (Bun.hash(a.key) < Bun.hash(b.key) ? -1 : 1))
const picked: Judged[] = []
for (const [verdict, amount] of Object.entries(WANTED)) {
  const candidates = shuffled.filter((r) => r.verdict === verdict)
  const isNew = (r: Judged) => !picked.some((p) => p.id === r.id)
  for (let i = 0; i < amount; i++) {
    const choice = candidates.find((r) => !picked.includes(r) && isNew(r)) ?? candidates.find((r) => !picked.includes(r))
    if (choice) picked.push(choice)
  }
}
const sheet = picked.toSorted((a, b) => (Bun.hash(a.key) < Bun.hash(b.key) ? -1 : 1))

const cards = sheet.map((row, i) => {
  const question = questions.find((q) => q.id === row.id)
  if (!question) throw new Error(`There is no question called ${row.id}.`)
  const choices = [['b', 'Benar'], ['g', 'Sebagian'], ['s', 'Salah']]
    .map(([value, label]) => `<label><input type="radio" autocomplete="off" name="${i + 1}" value="${value}"> ${label}</label>`)
    .join('')
  return `<section><h2>${i + 1}. ${Bun.escapeHTML(question.question)}</h2>
<p class="key"><b>Kunci:</b> ${Bun.escapeHTML(question.answer)}</p>
<div class="answer">${Bun.escapeHTML(row.content)}</div><fieldset><legend>Nilai</legend>${choices}</fieldset></section>`
})

const page = `<!doctype html><html lang="id"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Nilai jawaban</title>
<style>
body{font:16px/1.55 system-ui;max-width:760px;margin:0 auto;padding:24px 16px 120px;background:#fff;color:#1c1c1c}
section{border-top:1px solid #ccc;padding:20px 0}h1{font-size:24px}h2{font-size:18px}
.key{background:#eef6ee;padding:10px 12px}.answer{white-space:pre-wrap;overflow-wrap:anywhere;background:#f5f5f5;padding:12px}
fieldset{border:0;padding:12px 0 0;margin:0}legend{font-weight:600}label{display:inline-block;padding:8px 20px 8px 0;cursor:pointer}
footer{position:fixed;inset:auto 0 0;background:#fff;border-top:1px solid #999;padding:12px 16px;text-align:center}
#code{font:16px monospace;user-select:all}
</style>
<h1>Nilai ${sheet.length} jawaban</h1>
<p>Bandingkan jawaban dengan kuncinya. Abaikan gaya bahasa, panjang jawaban, dan nomor sumber.</p>
<ul><li><b>Benar</b>: semua hal penting di kunci ada, dan tidak ada yang bertentangan.</li>
<li><b>Sebagian</b>: minimal satu hal penting benar, tapi ada yang kurang atau salah.</li>
<li><b>Salah</b>: tidak ada hal penting yang benar, atau bilang tidak ada padahal ada.</li></ul>
${cards.join('\n')}
<footer><span id="left"></span> <span id="code"></span></footer>
<script>
function show(){const picked=[...document.querySelectorAll('input:checked')].map(i=>i.name+i.value);const left=${sheet.length}-picked.length
document.getElementById('left').textContent=left?'Belum dinilai: '+left:'Selesai. Kirim kode ini ke chat:'
document.getElementById('code').textContent=left?'':picked.join(' ')}
document.addEventListener('change',show);show()
</script></html>`

await Bun.write(file('results/grading.html'), page)
await Bun.write(file('results/grading-key.json'), JSON.stringify(sheet.map((r) => r.key), null, 1))
console.log(`${sheet.length} answers written to eval/results/grading.html`)
