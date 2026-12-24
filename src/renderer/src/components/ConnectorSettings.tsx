import { useEffect, useState } from 'react'
import type { ConnectorStatus } from '@shared/connectorCalls'
import { api } from '../lib/api'

/** Letting the musician's own Claude app or Codex work on the open song. */
export function ConnectorSettings() {
  const [status, setStatus] = useState<ConnectorStatus | null>(null)
  const [message, setMessage] = useState('')
  const [copied, setCopied] = useState('')
  const desktop = api.desktop!

  useEffect(() => {
    void desktop.call('connector:status').then(setStatus)
    return desktop.on('connector:status', setStatus)
  }, [desktop])

  const turn = async (on: boolean) => {
    setMessage('')
    setStatus(await desktop.call('connector:switch', on))
  }
  const install = async () => setMessage((await desktop.call('connector:install')).message)
  const save = async () => {
    const path = await desktop.call('connector:save')
    if (path) setMessage(`Saved ${path}. Drag it into the Claude app's window to install it.`)
  }
  const copy = async (which: 'claude' | 'codex') => {
    await desktop.call('connector:copy', which)
    setCopied(which)
    window.setTimeout(() => setCopied((c) => (c === which ? '' : c)), 2500)
  }

  const command = (which: 'claude' | 'codex', name: string) => (
    <div className="command">
      <h4>{name}</h4>
      <code tabIndex={0} aria-label={`Command for ${name}`}>{status!.commands[which]}</code>
      <button onClick={() => void copy(which)}>{copied === which ? 'Copied' : 'Copy command'}</button>
    </div>
  )

  return (
    <section>
      <h3>Let your Claude app write into Riff</h3>
      <p>Already pay for Claude? Turn this on, then ask Claude for lyrics, a melody or a whole section in its own window, and it lands in the song you have open here.</p>
      <details className="fold">
        <summary>What it can and can't do</summary>
        <p>It can read the open song, your song list and your notebook. It can write lyrics, a plan, new instruments and notes, and change the title, tempo and key. You can undo everything it does.</p>
        <p>It can't hear your recordings or change parts you played yourself. Riff's own buttons for writing still need ChatGPT or a key.</p>
        <p>There is no “Log in with Claude” button because Anthropic doesn't let other apps offer one. This way your Claude app does the work, signed in as you, and Riff never sees your account.</p>
      </details>
      {status?.on ? (
        <>
          <p role="status">
            <strong>On.</strong>{' '}
            {status.clients.length ? `Connected now: ${status.clients.join(', ')}.` : 'Nothing is connected yet. Add Riff to the app you use:'}
          </p>
          <div className="command">
            <h4>Claude app</h4>
            <div className="setup-row">
              <button className={status.clients.length ? '' : 'primary'} onClick={() => void install()}>Add to the Claude app</button>
              <button className="link" onClick={() => void save()}>Save the file instead</button>
            </div>
          </div>
          <details className="fold">
            <summary>Claude Code or Codex</summary>
            {command('claude', 'Claude Code')}
            {command('codex', 'Codex')}
          </details>
          <div className="setup-row"><button onClick={() => void turn(false)}>Turn off</button></div>
        </>
      ) : (
        <div className="setup-row"><button disabled={!status} onClick={() => void turn(true)}>Turn on</button></div>
      )}
      {status?.problem && <p className="error-text" role="alert">{status.problem}</p>}
      {message && <p role="status" className="who">{message}</p>}
    </section>
  )
}
