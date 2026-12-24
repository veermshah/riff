import { useEffect, useState } from 'react'
import { compareTone, type Balance } from '@shared/dsp/balance'
import type { FileKind } from '@shared/ipc'
import { useStudio } from '../../hooks/studio'
import type { MixCheck } from '../../hooks/useMixCheck'
import { api } from '../../lib/api'
import { fromBuffer } from '../../lib/audio'
import { audioJob } from '../../lib/audioJobs'
import { clock } from '../../lib/format'
import { CloseIcon } from '../Icons'

const AUDIO_FILE: FileKind = { label: 'Audio', ext: ['wav', 'mp3', 'flac', 'm4a', 'ogg', 'aac', 'webm'] }

interface Reference {
  name: string
  buffer: AudioBuffer
  loudness: number
  balance: Balance
  /** Seconds in, where its loudest part starts. */
  loudest: number
}

/** Kept while Riff is open, but never saved: it is somebody else's music. */
let kept: Reference | null = null

/** Your mix next to a song you like, both equally loud. */
export function ReferencePanel({ mix, mastered }: { mix: MixCheck; mastered: boolean }) {
  const { player, work, working } = useStudio()
  const { engine, playing } = player
  const [ref, setRef] = useState(kept)
  const [hearing, setHearing] = useState<'song' | 'reference'>('song')
  const [from, setFrom] = useState(kept?.loudest ?? 0)
  const report = mix.check?.report
  const mine = report ? (mastered ? report.after : report.before).integrated : null

  const choose = () => work('Listening to the reference…', async ({ signal }) => {
    const file = await api.openFile(AUDIO_FILE)
    if (!file) return
    const buffer = await new OfflineAudioContext(2, 1, engine?.sampleRate ?? 44100).decodeAudioData(new Uint8Array(file.bytes).buffer).catch(() => {
      throw new Error("That file isn't audio Riff can read. Try WAV, MP3 or FLAC.")
    })
    const { loudness, balance, shortTerm } = await audioJob('measure', { ...fromBuffer(buffer) }, true, { signal })
    if (!Number.isFinite(loudness.integrated)) throw new Error('That file is silent.')
    const at = shortTerm.reduce((best, v, i) => (v > shortTerm[best] ? i : best), 0)
    kept = { name: file.name.replace(/\.\w+$/, ''), buffer, loudness: loudness.integrated, balance, loudest: Math.max(0, at / 10 - 2) }
    setRef(kept)
    setFrom(kept.loudest)
  }, true)

  // Whichever is louder is turned down to meet the other.
  const levels = (loud: number, r: Reference) => ({ song: 10 ** (Math.min(0, r.loudness - loud) / 20), reference: 10 ** (Math.min(0, loud - r.loudness) / 20) })

  const hear = async (which: 'song' | 'reference', at = from) => {
    if (!engine || !ref) return
    let loud = mine
    if (loud === null) {
      const done = await mix.run()
      if (!done) return
      loud = done.report.before.integrated
    }
    if (!engine.playing) await player.play()
    const level = levels(loud, ref)
    if (which === 'reference') engine.playReference(ref.buffer, at, level.reference)
    else engine.stopReference(level.song)
    setHearing(which)
  }

  useEffect(() => { if (!playing) setHearing('song') }, [playing])
  // Leaving the tab leaves the comparison too.
  useEffect(() => () => engine?.stopReference(), [engine])

  const remove = () => {
    engine?.stopReference()
    kept = null
    setRef(null)
    setHearing('song')
  }

  return (
    <section className="reference">
      <div className="reference-head">
        <h3>Compare with a song you like</h3>
        {!ref && <button disabled={!!working} onClick={() => void choose()}>Choose a song…</button>}
      </div>
      {!ref ? <p>Pick an audio file from your computer. Riff plays both equally loud, so you hear the difference in sound, not in volume. The file stays on your computer.</p> : (
        <>
          <div className="reference-row">
            <div className="seg" role="group" aria-label="What you hear">
              <button className={hearing === 'song' ? 'on' : ''} aria-pressed={hearing === 'song'} disabled={!!working} onClick={() => void hear('song')}>Your song</button>
              <button className={hearing === 'reference' ? 'on' : ''} aria-pressed={hearing === 'reference'} disabled={!!working} onClick={() => void hear('reference')}>Reference</button>
            </div>
            <span className="reference-name" title={ref.name}>{ref.name}, {ref.loudness.toFixed(1).replace('-', '−')} LUFS</span>
            <button className="icon" aria-label="Remove the reference" title="Remove the reference" onClick={remove}><CloseIcon /></button>
          </div>
          <label className="reference-from">Reference starts at {clock(from)}
            <input type="range" min={0} max={Math.max(1, ref.buffer.duration - 3)} step={1} value={from} onChange={(e) => setFrom(+e.target.value)}
              onPointerUp={(e) => { if (hearing === 'reference') void hear('reference', +e.currentTarget.value) }} onKeyUp={(e) => { if (hearing === 'reference') void hear('reference', +e.currentTarget.value) }} />
          </label>
          {report ? (
            <ul className="tone-gaps">
              {compareTone(report.balance, ref.balance).map((g) => (
                <li key={g.band}>
                  <span className="tone-gap" aria-hidden="true"><i style={g.gap < 0 ? { right: '50%', width: `${Math.min(50, -g.gap * 4)}%` } : { left: '50%', width: `${Math.min(50, g.gap * 4)}%` }} /></span>
                  <span>{g.text}</span>
                </li>
              ))}
            </ul>
          ) : <p>Riff measures your song first, so both can be equally loud.</p>}
        </>
      )}
    </section>
  )
}
