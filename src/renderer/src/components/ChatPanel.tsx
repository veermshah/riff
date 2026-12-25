import { useEffect, useRef, useState } from 'react'
import type { ChatTurn } from '@shared/ipc'
import type { Study } from '@shared/study'
import { StudyCard } from './StudyCard'

interface Props {
  turns: (ChatTurn & { error?: boolean })[]
  busy: boolean
  /** What is being written, in words. */
  progress: string
  /** Whether requests are about the whole song or the selected section. */
  scope: 'song' | 'section'
  sectionName: string
  isLoop: boolean
  /** What was looked up for this song. */
  study?: Study
  onForgetStudy: () => void
  onScope: (s: 'song' | 'section') => void
  onSend: (prompt: string, scope?: 'song' | 'section') => void
  onCancel: () => void
}

const SECTION_IDEAS = ['Make the drums busier', 'Add a counter-melody', 'Make it darker', 'Strip it back']
const SONG_IDEAS = ['Make the last chorus bigger', 'Add a bridge', 'Shorten the intro', 'More space for my voice']
const GROW = 'Turn this loop into a full song'

export function ChatPanel({ turns, busy, progress, scope, sectionName, isLoop, study, onForgetStudy, onScope, onSend, onCancel }: Props) {
  const [text, setText] = useState('')
  const end = useRef<HTMLDivElement>(null)

  useEffect(() => {
    // Scroll only the log: on phones scrollIntoView would drag the whole page down to the composer.
    const log = end.current?.parentElement
    log?.scrollTo({ top: log.scrollHeight, behavior: 'smooth' })
  }, [turns, busy])

  const send = (p: string) => {
    const prompt = p.trim()
    if (!prompt || busy) return
    onSend(prompt)
    setText('')
  }

  return (
    <aside className="chat">
      <div className="chat-log">
        {turns.length === 0 && (
          <div className="chat-empty">
            <p>Say what to change, or tap an idea below. You can also click notes in and out by hand.</p>
          </div>
        )}
        {turns.map((t, i) => (
          <div key={i} className={`bubble ${t.role}${t.error ? ' error' : ''}`}>
            {t.text}
          </div>
        ))}
        {busy && (
          <div className="bubble assistant pending">
            <span className="spinner" /> <span>{progress}</span>
            <button className="link" onClick={onCancel}>Cancel</button>
          </div>
        )}
        {study && !busy && <StudyCard study={study} onForget={onForgetStudy} />}
        <div ref={end} />
      </div>

      <div className="chips">
        {isLoop && <button className="chip" disabled={busy} onClick={() => onSend(GROW, 'song')}>{GROW}</button>}
        {(scope === 'song' && !isLoop ? SONG_IDEAS : SECTION_IDEAS).slice(0, isLoop ? 3 : 4).map((s) => (
          <button key={s} className="chip" disabled={busy} onClick={() => send(s)}>
            {s}
          </button>
        ))}
      </div>
      <form
        className="chat-input"
        onSubmit={(e) => {
          e.preventDefault()
          send(text)
        }}
      >
        <textarea
          value={text}
          placeholder={scope === 'song' ? 'What should change in the song?' : `What should change in the ${sectionName}?`}
          aria-label="Ask for a change"
          rows={3}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              send(text)
            }
          }}
        />
        <div className="chat-send">
          <div className="seg small" role="group" aria-label="What to change">
            <button type="button" className={scope === 'song' ? 'on' : ''} onClick={() => onScope('song')}>Whole song</button>
            <button type="button" className={scope === 'section' ? 'on' : ''} onClick={() => onScope('section')} title={`Only the ${sectionName}`}>
              <span className="clip-text">{sectionName}</span>
            </button>
          </div>
          <button className="primary" type="submit" disabled={busy || !text.trim()}>
            Send
          </button>
        </div>
      </form>
    </aside>
  )
}
