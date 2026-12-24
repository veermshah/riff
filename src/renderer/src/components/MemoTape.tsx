import { useEffect, useRef, useState } from 'react'
import { MAX_MEMO_SECONDS, newNote, type IdeaNote } from '@shared/notes'
import { totalSteps } from '@shared/project'
import { useStudio } from '../hooks/studio'
import { audioSeconds } from '../lib/audio'
import { clock } from '../lib/format'
import { MemoRecorder } from '../lib/memo'
import { putMemo, saveNote } from '../lib/notebook'
import { Meter } from './Meter'

/** Record a voice memo: say it, sing it or hum it. */
export function MemoTape({ onClose, onKept }: { onClose: () => void; onKept: (n: IdeaNote) => void }) {
  const { project, player, audio } = useStudio()
  const [click, setClick] = useState(false)
  const [phase, setPhase] = useState<'idle' | 'opening' | 'on' | 'saving'>('idle')
  const [seconds, setSeconds] = useState(0)
  const [error, setError] = useState('')
  const tape = useRef<MemoRecorder | null>(null)
  useEffect(() => () => tape.current?.cancel(), [])

  const start = async () => {
    setError('')
    setPhase('opening')
    player.stop()
    const t = new MemoRecorder()
    tape.current = t
    t.onLost = () => void stop('The microphone was disconnected.')
    try {
      await t.start(audio.prefs, click && player.engine ? { engine: player.engine, bpm: project.bpm, steps: totalSteps(project) } : undefined)
      if (tape.current !== t) return t.cancel()
      setPhase('on')
    } catch (err) {
      t.cancel()
      setError(err instanceof Error ? err.message : String(err))
      setPhase('idle')
    }
  }

  const stop = async (why = '') => {
    const got = tape.current?.stop()
    tape.current = null
    if (!got) {
      setError(why || "I didn't hear anything. Check the microphone in Audio setup on the Record tab, then try again.")
      return setPhase('idle')
    }
    setPhase('saving')
    const note = newNote('', 'voice', { memo: { duration: audioSeconds(got.audio), ...(got.bpm ? { bpm: got.bpm } : {}) } })
    if (!(await putMemo(note.id, got.audio)) || !(await saveNote(note))) {
      setError('There is no room to store the memo on this computer.')
      return setPhase('idle')
    }
    onKept(note)
  }
  const now = useRef(stop)
  now.current = stop

  useEffect(() => {
    if (phase !== 'on') return
    const id = window.setInterval(() => {
      const s = tape.current?.seconds ?? 0
      setSeconds(s)
      if (s >= MAX_MEMO_SECONDS) void now.current()
    }, 100)
    return () => window.clearInterval(id)
  }, [phase])

  return (
    <div className="nb-tape">
      <div className="nb-row">
        {phase === 'on'
          ? <button className="rec on" onClick={() => void stop()}><span className="rec-dot" /> Stop, {seconds < 0 ? 'count-in' : clock(seconds)}</button>
          : <button className="rec" disabled={phase !== 'idle'} onClick={() => void start()}><span className="rec-dot" /> {phase === 'opening' ? 'Opening the mic…' : phase === 'saving' ? 'Saving…' : 'Record'}</button>}
        {phase === 'on' && tape.current && <Meter level={tape.current.level} />}
        <span className="spacer" />
        <button className="link" onClick={onClose}>{phase === 'on' ? 'Throw it away' : 'Close'}</button>
      </div>
      <label className="check">
        <input type="checkbox" checked={click} disabled={phase !== 'idle'} onChange={(e) => setClick(e.target.checked)} />
        Hum to a click at {project.bpm} BPM, so it lands on the beat when it becomes a melody
      </label>
      {error && <p className="error-text" role="alert">{error}</p>}
    </div>
  )
}
