import { afterEach, expect, test } from 'bun:test'
import { env } from '../src/env'
import { applySettings, cleanUrl } from '../src/settings'

const keys = { CHAT_API_KEY: process.env.CHAT_API_KEY, OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY }
const router = { url: 'https://router.test/v1', key: 'router-saved', model: 'router-model' }
const chat = { url: 'https://chat.test/v1', key: 'chat-saved', model: 'chat-model' }
const now = () => ({ url: env.chatUrl, key: env.chatKey, model: env.chatModel })

afterEach(() => {
  applySettings({})
  for (const [name, value] of Object.entries(keys)) value === undefined ? delete process.env[name] : (process.env[name] = value)
})

test('saved settings are used at once, each with its own key', () => {
  applySettings({ general: router, chat })
  expect(now()).toEqual(chat)
  expect({ url: env.openRouterUrl, key: env.openRouterKey, model: env.openRouterModel }).toEqual(router)
})

test('two keys for one address stay apart', () => {
  applySettings({ general: router, chat: { ...chat, url: router.url } })
  expect(env.chatKey).toBe('chat-saved')
  expect(env.openRouterKey).toBe('router-saved')
})

test('without settings, .env counts again', () => {
  const before = { url: env.openRouterUrl, model: env.openRouterModel, chatUrl: env.chatUrl, chatModel: env.chatModel }
  process.env.OPENROUTER_API_KEY = 'from-env'
  applySettings({ general: router, chat })
  applySettings({})
  expect({ url: env.openRouterUrl, model: env.openRouterModel, chatUrl: env.chatUrl, chatModel: env.chatModel }).toEqual(before)
  expect(env.openRouterKey).toBe('from-env')
})

test('an address is cleaned, and refused when it cannot work', () => {
  expect(cleanUrl(' https://chat.test/v1/ ')).toBe('https://chat.test/v1')
  expect(cleanUrl('https://chat.test/v1/chat/completions')).toBe('https://chat.test/v1')
  expect(cleanUrl('http://127.0.0.1:11434/v1')).toBe('http://127.0.0.1:11434/v1')
  for (const bad of ['', 'chat.test/v1', 'ftp://chat.test', 'https://user:pass@chat.test/v1', 'https://chat.test/v1?key=1']) expect(cleanUrl(bad)).toBeNull()
})
