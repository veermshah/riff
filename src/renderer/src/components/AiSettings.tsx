import '../styles/ai.css'
import { useEffect, useState } from 'react'
import { AI_NAMES, USAGE_URL, type ChatGptAccount } from '@shared/chatgpt'
import type { AiProvider, Settings } from '@shared/ipc'
import type { AiModel } from '@shared/openai'
import logo from '../assets/chatgpt-logo-white.svg'
import { api } from '../lib/api'
import { ConnectorSettings } from './ConnectorSettings'

const CLAUDE_MODELS: AiModel[] = [
  { id: 'claude-opus-5-6', name: 'Claude Opus 5.6 (default)' },
  { id: 'claude-sonnet-5-6', name: 'Claude Sonnet 5.6 (half the price)' },
  { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5 (cheapest, simpler music)' },
  { id: 'claude-fable-5-2', name: 'Claude Fable 5.2 (most capable, twice the price)' }
]

interface Props {
  settings: Settings
  setup?: boolean
  onChange: (s: Settings) => void
  /** An AI was just connected. `notice` asks to explain that the ChatGPT plan is being used. */
  onConnected: (notice: boolean) => void
}

/** Which AI to use and how to connect it, shown in Settings. */
export function AiSettings({ settings, setup, onChange, onConnected }: Props) {
  const key = <KeySettings settings={settings} setup={setup} onChange={onChange} onConnected={onConnected} />
  if (!api.desktop) {
    return (
      <div className="ai-settings">
        {key}
        <section>
          <h3>In the desktop app</h3>
          <p>There you can also sign in with ChatGPT and use the plan you already have, or let your own Claude app write straight into your song.</p>
        </section>
      </div>
    )
  }
  const both = settings.hasKey && settings.chatgpt.account
  return (
    <div className="ai-settings">
      {both && (
        <div className="setup-row">
          <span id="ai-choice">Who writes for you</span>
          <div className="seg" role="group" aria-labelledby="ai-choice">
            {(['chatgpt', 'anthropic'] as AiProvider[]).map((ai) => (
              <button key={ai} className={settings.ai === ai ? 'on' : ''} aria-pressed={settings.ai === ai} onClick={async () => onChange(await api.updateSettings({ ai }))}>
                {ai === 'chatgpt' ? 'ChatGPT plan' : 'Claude, with my key'}
              </button>
            ))}
          </div>
        </div>
      )}
      <ChatGptSettings settings={settings} onChange={onChange} onConnected={onConnected} />
      <ConnectorSettings />
      {key}
    </div>
  )
}

function ModelChoice({ ai, models, settings, onChange }: { ai: AiProvider; models: AiModel[]; settings: Settings; onChange: (s: Settings) => void }) {
  const model = settings.models[ai]
  return (
    <label>
      {AI_NAMES[ai]} model
      <select value={model} onChange={async (e) => onChange(await api.updateSettings({ ai, model: e.target.value }))}>
        {models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        {!models.some((m) => m.id === model) && <option value={model}>{model}</option>}
      </select>
    </label>
  )
}

function ChatGptSettings({ settings, onChange, onConnected }: Omit<Props, 'setup'>) {
  const { account, saved } = settings.chatgpt
  const [waiting, setWaiting] = useState(false)
  const [switching, setSwitching] = useState(false)
  const [message, setMessage] = useState('')
  const [models, setModels] = useState<AiModel[]>([])

  useEffect(() => {
    setModels([])
    if (!account) return
    let current = true
    void api.desktop?.call('chatgpt:models').then((r) => {
      if (!current) return
      if (r.ok) setModels(r.models)
      else setMessage(r.error)
    })
    return () => { current = false }
  }, [account?.id])

  // Closing Settings gives up on a sign-in that is still waiting.
  useEffect(() => () => void api.desktop?.call('chatgpt:cancel'), [])

  const signIn = async (id?: string) => {
    setMessage('')
    setWaiting(true)
    const res = await api.desktop!.call('chatgpt:signIn', id)
    setWaiting(false)
    onChange(await api.getSettings())
    if (!res.ok) return setMessage(res.error)
    setSwitching(false)
    onConnected(res.first)
  }

  const signOut = async () => {
    const { confirmed } = await api.desktop!.call('chatgpt:signOut')
    onChange(await api.getSettings())
    setMessage(confirmed ? '' : "Signed out here, but Riff couldn't tell ChatGPT. To be sure, disconnect Riff in ChatGPT's settings too.")
  }

  const button = (a?: ChatGptAccount) => (
    <button key={a?.id ?? 'new'} className="siwc" onClick={() => void signIn(a?.id)}>
      <img src={logo} alt="" width={20} height={20} /> Continue with ChatGPT
    </button>
  )

  return (
    <section>
      <h3>Use your ChatGPT plan</h3>
      {waiting ? (
        <div className="setup-row">
          <span role="status"><span className="spinner" /> Finish signing in in your browser. Riff is waiting for you.</span>
          <button onClick={() => void api.desktop!.call('chatgpt:cancel')}>Cancel</button>
        </div>
      ) : account && !switching ? (
        <>
          <p>Signed in as <strong className="who">{account.email}</strong>. What you ask Riff to write counts towards your ChatGPT plan. <a href={USAGE_URL} target="_blank" rel="noreferrer">Manage usage</a></p>
          <ModelChoice ai="chatgpt" models={models} settings={settings} onChange={onChange} />
          <div className="setup-row">
            <button onClick={() => void signOut()}>Sign out</button>
            <button className="link" onClick={() => setSwitching(true)}>Use a different account</button>
          </div>
        </>
      ) : (
        <>
          <p>Riff writes songs and lyrics with the ChatGPT plan you already have. Riff itself costs nothing, and there is no key to copy.</p>
          {saved.map((a) => (
            <div className="setup-row" key={a.id}>
              {button(a)}
              <span>as <span className="who">{a.email}</span></span>
            </div>
          ))}
          <div className="setup-row">
            {saved.length || account ? <button className="link" onClick={() => void signIn()}>Sign in to another ChatGPT account</button> : button()}
            {account && <button className="link" onClick={() => setSwitching(false)}>Keep {account.email}</button>}
          </div>
        </>
      )}
      {message && <p className="error-text" role="alert">{message}</p>}
    </section>
  )
}

function KeySettings({ settings, setup, onChange, onConnected }: Props) {
  const [key, setKey] = useState('')
  const save = async () => {
    if (!key.trim()) return
    onChange(await api.updateSettings({ apiKey: key }))
    setKey('')
    onConnected(false)
  }
  return (
    <section>
      <h3>Use an Anthropic API key</h3>
      <p>
        Claude writes for you and Anthropic bills you for what you use.{' '}
        <a href="https://platform.claude.com/settings/keys" target="_blank" rel="noreferrer">Get a key</a>
      </p>
      <label>
        API key
        <span className="setup-row">
          <input
            type="password"
            value={key}
            autoComplete="off"
            spellCheck={false}
            autoFocus={setup && !api.desktop}
            placeholder={settings.hasKey ? 'Saved. Paste a new one to replace it' : 'sk-ant-…'}
            onChange={(e) => setKey(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void save() }}
          />
          <button type="button" className={key.trim() ? 'primary' : ''} disabled={!key.trim()} onClick={() => void save()}>Save key</button>
        </span>
        <small>
          {api.desktop
            ? 'Kept on this computer, encrypted where the system allows it, and only ever sent to Anthropic.'
            : 'Kept only in this browser. Requests go straight from here to Anthropic; this site never sees your key.'}
        </small>
      </label>
      {settings.hasKey && (
        <>
          <ModelChoice ai="anthropic" models={CLAUDE_MODELS} settings={settings} onChange={onChange} />
          <div className="setup-row">
            {!settings.ai && (
              <button className="primary" onClick={async () => {
                onChange(await api.updateSettings({ ai: 'anthropic' }))
                onConnected(false)
              }}>
                Write with this key
              </button>
            )}
            <button onClick={async () => onChange(await api.updateSettings({ apiKey: '' }))}>Remove saved key</button>
          </div>
        </>
      )}
    </section>
  )
}
