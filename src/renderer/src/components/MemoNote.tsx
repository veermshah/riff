import { useEffect, useRef, useState } from 'react'
import { addMelody, melodyOf, roomFor, type HeardNote } from '@shared/hum'
import { noteTitle, type IdeaNote } from '@shared/notes'
import { STEPS_PER_BAR, pitchToMidi, type Note } from '@shared/song'
import { stepSeconds } from '@shared/project'
import { isMelodyPart } from '@shared/vocals/tune'
import { useStudio } from '../hooks/studio'
import { toBuffer } from '../lib/audio'
import { nativeContext } from '../lib/audioDevices'
import { listen as hear } from '../lib/ears'
import { getMemo, hasMemo } from '../lib/notebook'
import { homeOf } from '../lib/syncStore'
import { PlayIcon, StopIcon } from './Icons'

/** Play something once; returns how to stop it. */
function playBuffer(buffer: AudioBuffer, onEnd: () => void): () => void {
  const ctx = nativeContext()
  void ctx.resume()
  const src = ctx.createBufferSource()
  src.buffer = buffer
  src.connect(ctx.destination)
  src.onended = onEnd
  src.start()
  return () => { src.onended = null; src.stop() }
}

/** The melody on a plain, soft tone, to check it by ear. */
function playNotes(notes: Note[], bpm: number, onEnd: () => void): () => void {
  const ctx = nativeContext()
  void ctx.resume()
  const out = ctx.createGain()
  out.gain.value = 0.25
  out.connect(ctx.destination)
  const step = stepSeconds(bpm)
  const t0 = ctx.currentTime + 0.06
  let last: OscillatorNode | null = null
  for (const n of notes) {
    const o = ctx.createOscillator()
    const g = ctx.createGain()
    const [a, b] = [t0 + n.start * step, t0 + (n.start + n.length) * step]
    o.type = 'triangle'
    o.frequency.value = 440 * 2 ** ((pitchToMidi(n.pitch)! - 69) / 12)
    g.gain.setValueAtTime(0, a)
    g.gain.linearRampToValueAtTime(n.velocity, a + 0.012)
    g.gain.setTargetAtTime(0, Math.max(a + 0.02, b - 0.04), 0.02)
    o.connect(g).connect(out)
    o.start(a)
    o.stop(b + 0.08)
    last = o
  }
  if (last) last.onended = onEnd
  return () => { if (last) last.onended = null; out.disconnect() }
}

/** Listen to a memo, and turn a hummed one into a melody for the song. */
export function MemoNote({ note }: { note: IdeaNote }) {
  const { project, latest, edit, player, flash, setSelected, setTab } = useStudio()
  const [playing, setPlaying] = useState<'' | 'memo' | 'melody'>('')
  const [heard, setHeard] = useState<HeardNote[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [as, setAs] = useState<'part' | 'vocal'>('part')
  const stop = useRef<(() => void) | null>(null)
  const hush = () => {
    stop.current?.()
    stop.current = null
    setPlaying('')
  }
  useEffect(() => () => stop.current?.(), [])
  /** Set when the sound isn't here: the computer that has it, or '' if that isn't known. */
  const [away, setAway] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void hasMemo(note.id).then(async (here) => {
      const home = here ? null : ((await homeOf(note.id)) ?? '')
      if (live) setAway(home)
    })
    return () => { live = false }
  }, [note.id])

  const { section } = player
  const melody = heard && melodyOf(heard, { bpm: note.memo?.bpm ?? project.bpm, key: project.key, steps: roomFor(project, section.id) * STEPS_PER_BAR, onBeat: !!note.memo?.bpm })

  const load = async () => {
    const audio = await getMemo(note.id)
    if (!audio) setError('The sound of this memo is not on this computer.')
    return audio
  }
  const listen = async () => {
    if (playing) return hush()
    const audio = await load()
    if (!audio) return
    player.stop()
    setPlaying('memo')
    stop.current = playBuffer(toBuffer(audio), hush)
  }
  const find = async () => {
    setBusy(true)
    setError('')
    const audio = await load()
    try {
      const [samples] = audio?.channels ?? []
      const notes = samples && await hear('hum', { samples, sampleRate: audio!.sampleRate }, [samples.buffer])
      if (notes?.length) setHeard(notes)
      else if (notes) setError("I couldn't hear any notes in this. Hum or sing a little louder, one note at a time.")
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
    setBusy(false)
  }

  const add = () => {
    if (!melody) return
    const next = addMelody(latest.current, section.id, melody, as)
    if (!next) return flash('Your band is full. Remove an instrument on the Arrange tab first.')
    edit((p) => addMelody(p, section.id, melody, as)?.project ?? p)
    hush()
    setSelected(next.part)
    setTab('arrange')
    flash(`“${noteTitle(note)}” is in the ${section.name} now. Press play to hear it with the band.`)
  }

  const guide = as === 'vocal' && project.parts.find(isMelodyPart)
  if (away !== null) return <p className="nb-memo">The sound of this memo is {away ? <>on <strong>{away}</strong></> : 'not on this computer'}. Voice memos stay on the computer they were recorded on.</p>
  return (
    <div className="nb-memo">
      <div className="nb-row">
        <button onClick={() => void listen()}>{playing === 'memo' ? <StopIcon /> : <PlayIcon />} {playing === 'memo' ? 'Stop' : 'Listen'}</button>
        <button onClick={() => void find()} disabled={busy}>{busy ? 'Listening for notes…' : heard ? 'Find the melody again' : 'Turn it into a melody'}</button>
      </div>
      {error && <p className="error-text" role="alert">{error}</p>}
      {melody && melody.notes.length > 0 && (
        <>
          <MelodyDrawing notes={melody.notes} />
          <p>
            {melody.notes.length} {melody.notes.length === 1 ? 'note' : 'notes'} in {project.key}, at {project.bpm} BPM.
            {melody.moved !== 0 && ` You hummed it ${Math.abs(melody.moved)} semitone${Math.abs(melody.moved) === 1 ? '' : 's'} too ${melody.moved > 0 ? 'low' : 'high'} for the song, so I moved it ${melody.moved > 0 ? 'up' : 'down'}.`}
            {melody.cut && ` It is longer than the ${section.name}, so only the first ${roomFor(project, section.id)} bars fit.`}
          </p>
          <div className="nb-row">
            <button onClick={() => { if (playing) hush(); else { player.stop(); setPlaying('melody'); stop.current = playNotes(melody.notes, project.bpm, hush) } }}>
              {playing === 'melody' ? <StopIcon /> : <PlayIcon />} {playing === 'melody' ? 'Stop' : 'Hear it'}
            </button>
            <div className="seg small" role="group" aria-label="What the melody is for">
              <button className={as === 'part' ? 'on' : ''} aria-pressed={as === 'part'} onClick={() => setAs('part')}>An instrument plays it</button>
              <button className={as === 'vocal' ? 'on' : ''} aria-pressed={as === 'vocal'} onClick={() => setAs('vocal')}>I sing it</button>
            </div>
            <button className="primary" onClick={add}>Add it to the {section.name}</button>
          </div>
          {guide && !!section.notes[guide.id]?.length && <p className="muted">This takes the place of the vocal melody the {section.name} has now.</p>}
        </>
      )}
    </div>
  )
}

/** The melody as marks on a strip: time across, pitch up. */
function MelodyDrawing({ notes }: { notes: Note[] }) {
  const midi = notes.map((n) => pitchToMidi(n.pitch)!)
  const [lo, hi] = [Math.min(...midi) - 1, Math.max(...midi) + 1]
  const end = Math.ceil(Math.max(...notes.map((n) => n.start + n.length)) / STEPS_PER_BAR) * STEPS_PER_BAR
  const H = 60
  const row = H / (hi - lo + 1)
  return (
    <svg className="nb-melody" viewBox={`0 0 ${end} ${H}`} preserveAspectRatio="none" role="img" aria-label={`Melody: ${notes.map((n) => n.pitch).join(', ')}`}>
      {Array.from({ length: end / 4 }, (_, i) => <rect key={i} x={i * 4} y={0} width={i % 4 ? 0.06 : 0.16} height={H} className="beat" />)}
      {notes.map((n, i) => <rect key={n.start} x={n.start + 0.08} y={(hi - midi[i]) * row} width={n.length - 0.16} height={Math.max(4, row)} className="note" />)}
    </svg>
  )
}
