import { useState } from 'react'
import type { Settings } from '@shared/ipc'
import { api, isDesktop } from '../lib/api'
import { AccountSettings } from './AccountSettings'
import { AiSettings } from './AiSettings'

interface Props {
  settings: Settings
  /** First-run version: shown when you try to create before adding a key. */
  setup?: boolean
  onClose: () => void
  onSaved: (s: Settings) => void
}

const MODELS = [
  { id: 'claude-opus-5-6', label: 'Claude Opus 5.6 (default)' },
  { id: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6 (half the price)' },
  { id: 'claude-fable-5-2', label: 'Claude Fable 5.2 (most capable)' }
]

export function SettingsModal({ settings, setup, onClose, onSaved }: Props) {
  const [key, setKey] = useState('')
  const [model, setModel] = useState(settings.model)
  const [saving, setSaving] = useState(false)

  const save = async () => {
    setSaving(true)
    const s = await api.updateSettings({ ...(key.trim() ? { apiKey: key } : {}), ...(model !== settings.model ? { model } : {}) })
    setSaving(false)
    onSaved(s)
  }

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        {setup ? (
          <>
            <h2>One quick step before Claude composes</h2>
            <p className="modal-intro">
              Riff runs on your own Anthropic API key. Paste it once and every song after this starts right away.{' '}
              <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noreferrer">Get a key ↗</a>
            </p>
          </>
        ) : (
          <h2>Settings</h2>
        )}
        <label>
          Anthropic API key
          <input
            type="password"
            value={key}
            autoFocus
            placeholder={settings.hasApiKey ? '•••••••• saved — paste a new key to replace' : 'sk-ant-…'}
            onChange={(e) => setKey(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (key.trim() || !setup)) save()
            }}
          />
          <small>
            {isDesktop
              ? 'Stored on this computer, encrypted with your OS keychain. Falls back to the ANTHROPIC_API_KEY environment variable.'
              : 'Stored only in this browser. Requests go straight from your browser to api.anthropic.com; this site never sees your key.'}
          </small>
        </label>
        {!setup && (<label>
          Model
          <select value={model} onChange={(e) => setModel(e.target.value)}>
            {MODELS.map((m) => (
              <option key={m.id} value={m.id}>{m.label}</option>
            ))}
            {!MODELS.some((m) => m.id === model) && <option value={model}>{model}</option>}
          </select>
        </label>)}
        <AiSettings />
        {!setup && <AccountSettings />}
        <div className="modal-actions">
          {settings.hasApiKey && !setup && (
            <button
              className="danger"
              onClick={async () => onSaved(await api.updateSettings({ apiKey: '' }))}
            >
              Remove saved key
            </button>
          )}
          <span className="spacer" />
          <button onClick={onClose}>Cancel</button>
          <button className="primary" disabled={saving || (setup && !key.trim())} onClick={save}>
            {setup ? 'Save and create' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  )
}
