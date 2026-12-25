import '../styles/ai.css'
import { useEffect, useState } from 'react'
import { USAGE_URL } from '@shared/chatgpt'
import { useStudio } from '../hooks/studio'
import { api } from '../lib/api'

const usage = <a href={USAGE_URL} target="_blank" rel="noreferrer">Manage usage</a>

/** Under the conversation: whose plan is paying for it, and who else can change the song. */
export function AiStatus() {
  const { settings, openSettings } = useStudio()
  const [clients, setClients] = useState<string[]>([])
  const [limit, setLimit] = useState(false)

  useEffect(() => {
    const d = api.desktop
    if (!d) return
    void d.call('connector:status').then((s) => setClients(s.clients))
    const off = [d.on('connector:status', (s) => setClients(s.clients)), d.on('ai:limit', () => setLimit(true))]
    return () => off.forEach((f) => f())
  }, [])
  useEffect(() => setLimit(false), [settings.ai, settings.chatgpt.account?.id])

  const plan = settings.ai === 'chatgpt'
  if (!plan && !clients.length) return null
  return (
    <div className="ai-status">
      {plan && limit ? (
        <div className="limit" role="alert">
          <p><strong>ChatGPT usage limit reached.</strong> It can be your plan's limit or the one set for Riff.</p>
          {usage}
          <button className="link" onClick={() => setLimit(false)}>Hide</button>
        </div>
      ) : plan && <p>Using ChatGPT plan. {usage}</p>}
      {clients.length > 0 && (
        <p>{clients.join(' and ')} {clients.length > 1 ? 'are' : 'is'} connected and can change this song. <button className="link" onClick={openSettings}>Settings</button></p>
      )}
    </div>
  )
}
