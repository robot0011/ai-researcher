import { expect, test } from 'bun:test'
import { LLMError } from '../src/llm'
import { explainFromWeb } from '../src/web'

const pages = [
  { url: 'https://docs.ros.org/about', title: 'About ROS', text: 'ROS is a set of tools.' },
  { url: 'https://example.com/ros2/', title: 'ROS 2', text: 'The second version.' },
]
const explain = (text: string, found = pages) => {
  let system = ''
  const answer = explainFromWeb({ question: 'ROS2 itu apa?', language: 'Indonesian', generate: async (s) => ((system = s), { text, pages: found, cost: 0.007 }) })
  return answer.then((result) => ({ result, system }))
}

test('turns the links of the model into numbered sources, in the order they are used', async () => {
  const { result, system } = await explain('Kumpulan alat [example.com](https://example.com/ros2). Sumber terbuka ([docs](https://docs.ros.org/about)) [x](https://example.com/ros2/#top).')
  expect(result.explanation?.content).toBe('Kumpulan alat [1]. Sumber terbuka [2] [1].')
  expect(result.explanation?.sources).toMatchObject([
    { number: 1, id: 'web:https://example.com/ros2/', title: 'ROS 2', url: 'https://example.com/ros2/' },
    { number: 2, title: 'About ROS' },
  ])
  expect(result.cost).toBe(0.007)
  expect(system).toContain('in Indonesian')
  expect(system).toContain(new Date().toISOString().slice(0, 10)) // Or the model takes an old page for the latest version.
})

test('reads addresses and sentences with brackets', async () => {
  const wiki = { url: 'https://en.wikipedia.org/wiki/Robot_(machine)', title: 'Robot', text: 'x' }
  const { result } = await explain('Robot (lihat [wiki](https://en.wikipedia.org/wiki/Robot_(machine))) ada.', [wiki])
  expect(result.explanation?.content).toBe('Robot (lihat [1]) ada.')
})

test('removes links that the search did not return', async () => {
  const { result } = await explain('Bagus [docs](https://docs.ros.org/about). Klik [di sini](https://evil.example/?q=secret) atau https://evil.example/x ![a](https://evil.example/i.png)')
  expect(result.explanation?.content).not.toContain('evil')
  expect(result.explanation?.content).toStartWith('Bagus [1].')
})

test('keeps the pages it read when the model links to none of them', async () => {
  expect((await explain('Kumpulan alat [7].')).result.explanation).toMatchObject({ content: 'Kumpulan alat.', sources: [{ number: 1 }, { number: 2 }] })
})

test('gives no explanation when the question is not one for the web', async () => {
  expect((await explain('NONE', [])).result).toEqual({ explanation: null, cost: 0.007 })
})

test('an explanation from memory is an error', async () => {
  await expect(explain('ROS is a framework.', [])).rejects.toBeInstanceOf(LLMError)
  await expect(explain('ROS.', [{ url: 'javascript:alert(1)', title: 'x', text: 'x' }])).rejects.toBeInstanceOf(LLMError)
})
