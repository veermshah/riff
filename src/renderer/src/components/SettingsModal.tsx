import { useEffect, useState } from 'react'
import { USAGE_URL } from '@shared/chatgpt'
import type { Settings } from '@shared/ipc'
import { AccountSettings } from './AccountSettings'
import { AiSettings } from './AiSettings'
import { CloseIcon } from './Icons'

interface Props {
  settings: Settings
  /** First-run version: shown when you ask for something before an AI is connected. */
  setup?: boolean
  onChange: (s: Settings) => void
  /** Setup is done: carry on with what was asked. */
  onReady: () => void
  onClose: () => void
}

export function SettingsModal({ settings, setup, onChange, onReady, onClose }: Props) {
  /** Shown once, after the first sign-in with ChatGPT. */
  const [notice, setNotice] = useState(false)
  const done = () => (setup ? onReady() : setNotice(false))
  const leave = notice ? done : onClose

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') leave() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  if (notice) {
    return (
      <div className="modal-backdrop">
        <div className="modal" role="dialog" aria-modal="true" aria-label="You're using your ChatGPT plan">
          <h2>You're using your ChatGPT plan</h2>
          <p className="modal-intro">
            The songs and lyrics you ask Riff for now count towards it. You can see how much Riff uses, and set a limit for it, in ChatGPT's settings.
          </p>
          <div className="modal-actions">
            <a href={USAGE_URL} target="_blank" rel="noreferrer">Manage usage</a>
            <span className="spacer" />
            <button className="primary" autoFocus onClick={done}>Got it</button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal wide setup settings" role="dialog" aria-modal="true" aria-label="Settings" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>{setup ? 'Who should write for you?' : 'Settings'}</h2>
          <span className="spacer" />
          <button className="icon" onClick={onClose} title="Close" aria-label="Close"><CloseIcon /></button>
        </div>
        {setup && <p className="modal-intro">Riff needs an AI to write music and words. Connect one once, and it carries on with what you just asked for.</p>}
        <AiSettings
          settings={settings}
          setup={setup}
          onChange={onChange}
          onConnected={(first) => {
            if (first) setNotice(true)
            else if (setup) onReady()
          }}
        />
        {!setup && <AccountSettings />}
      </div>
    </div>
  )
}
