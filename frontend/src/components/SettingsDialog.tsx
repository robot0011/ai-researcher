import React, { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2, X } from 'lucide-react'
import { checkProvider, clearProvider, readSettings, saveProvider } from '../api.ts'
import { DEFAULTS, Preferences, TEXT_SIZES } from '../preferences.ts'
import { ModelSettings, Provider, ProviderSettings } from '../types.ts'

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

const FROM = {
  app: 'Set here.',
  env: 'From the file .env.',
  general: 'Not set, so the general provider writes the answers.',
}

interface ProviderFormProps {
  provider: Provider
  title: string
  about: string
  settings: ProviderSettings
  onChanged: (settings: ModelSettings) => void
}

const ProviderForm: React.FC<ProviderFormProps> = ({ provider, title, about, settings, onChanged }) => {
  const [url, setUrl] = useState(settings.url)
  const [model, setModel] = useState(settings.model)
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [result, setResult] = useState<{ works: boolean; text: string } | null>(null)

  const run = async (work: () => Promise<void>) => {
    setResult(null)
    try {
      await work()
    } catch (error) {
      setResult({ works: false, text: messageOf(error) })
    }
    setBusy(null)
  }
  const show = (all: ModelSettings) => {
    setUrl(all[provider].url)
    setModel(all[provider].model)
    setKey('')
    onChanged(all)
  }

  const save = (event: React.FormEvent) => {
    event.preventDefault()
    setBusy('Saving...')
    void run(async () => {
      show(await saveProvider(provider, { url, model, ...(key.trim() && { key: key.trim() }) }))
      setBusy('Saved. Asking the provider if it works...')
      try {
        await checkProvider(provider)
        setResult({ works: true, text: 'Saved, and it works.' })
      } catch (error) {
        setResult({ works: false, text: `Saved, but a test failed: ${messageOf(error)}` })
      }
    })
  }
  const clear = () => {
    setBusy('Removing...')
    void run(async () => {
      show(await clearProvider(provider))
      setResult({ works: true, text: 'Removed. The settings in .env count again.' })
    })
  }

  const field = (name: string) => `${provider}-${name}`
  return (
    <form className="settings-form" onSubmit={save}>
      <h3>{title}</h3>
      <p className="review-quiet">{about} {FROM[settings.from]}</p>
      <label htmlFor={field('url')}>Endpoint</label>
      <input id={field('url')} className="input-field" type="url" required maxLength={500} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://openrouter.ai/api/v1" />
      <label htmlFor={field('key')}>API key</label>
      <input
        id={field('key')}
        className="input-field"
        type="password"
        autoComplete="new-password"
        maxLength={500}
        value={key}
        onChange={(e) => setKey(e.target.value)}
        placeholder={settings.has_key ? `In use${settings.key_end ? `, ends in ${settings.key_end}` : ''}. Leave empty to keep it` : 'No key yet'}
      />
      <label htmlFor={field('model')}>Model</label>
      <input id={field('model')} className="input-field" required maxLength={200} value={model} onChange={(e) => setModel(e.target.value)} />
      <div className="plan-actions">
        <button type="submit" className="btn-primary" disabled={busy !== null}>Save and test</button>
        {settings.from === 'app' && <button type="button" className="btn-ghost" disabled={busy !== null} onClick={clear}>Remove</button>}
        {busy && <span role="status" className="review-quiet"><Loader2 className="spin" style={{ width: 13, height: 13 }} /> {busy}</span>}
      </div>
      {result && <p role={result.works ? 'status' : 'alert'} className={result.works ? 'settings-works' : 'settings-fails'}>{result.text}</p>}
    </form>
  )
}

interface SettingsDialogProps {
  preferences: Preferences
  onPreferences: (preferences: Preferences) => void
  onClose: () => void
}

export const SettingsDialog: React.FC<SettingsDialogProps> = ({ preferences, onPreferences, onClose }) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null)
  useEffect(() => dialogRef.current?.showModal(), [])
  const queries = useQueryClient()
  const { data: settings, error } = useQuery({ queryKey: ['settings'], queryFn: readSettings, staleTime: 0, retry: false })
  const onChanged = (changed: ModelSettings) => queries.setQueryData(['settings'], changed)

  return (
    <dialog ref={dialogRef} className="settings" aria-labelledby="settings-title" onClose={onClose}>
      <div className="panel-header">
        <h2 id="settings-title">Settings</h2>
        <button type="button" className="btn-ghost" aria-label="Close settings" onClick={() => dialogRef.current?.close()}><X style={{ width: 16, height: 16 }} /></button>
      </div>
      <div className="settings-body">
        <section className="settings-form">
          <h3 id="text-size">Text size</h3>
          <div className="plan-actions" role="group" aria-labelledby="text-size">
            {TEXT_SIZES.map(({ size, label }) => (
              <button key={size} type="button" className={`btn-secondary ${preferences.textSize === size ? 'is-chosen' : ''}`} aria-pressed={preferences.textSize === size} onClick={() => onPreferences({ ...preferences, textSize: size })}>{label}</button>
            ))}
          </div>
        </section>
        <section className="settings-form">
          <h3>Panel width</h3>
          <p className="review-quiet">Drag the space between two panels to change their width.</p>
          <div className="plan-actions">
            <button type="button" className="btn-secondary" onClick={() => onPreferences({ ...DEFAULTS, textSize: preferences.textSize })}>Normal widths</button>
          </div>
        </section>
        {error && <p role="alert" className="settings-fails">{error.message}</p>}
        {settings && (
          <>
            <ProviderForm provider="chat" title="Chat" about="Writes the answers. Any OpenAI-compatible provider works." settings={settings.chat} onChanged={onChanged} />
            <ProviderForm provider="general" title="General" about="Embeddings, reranker, web search and reading papers. This needs OpenRouter, or a provider that offers the same." settings={settings.general} onChanged={onChanged} />
            <p className="review-quiet">
              Embeddings use {settings.embedding_model} and the reranker {settings.rerank_model}. These are set in .env, because after a change of the embedding model every paper has to be read again.
            </p>
            <p className="review-quiet">Keys are kept unencrypted in the database of this app, as they are in .env.</p>
          </>
        )}
      </div>
    </dialog>
  )
}
