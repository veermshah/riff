import { useState } from 'react'
import { flatten, type Project } from '@shared/project'
import { VOICES, type VoiceId } from '@shared/song'
import { CAST } from '@shared/vocals/cast'
import { DOWNLOAD_SIZE } from '@shared/vocals/kokoro'
import { vocalMelody } from '@shared/vocals/tune'
import type { Vocals } from '../hooks/useVocals'
import '../styles/guide.css'

interface Props {
  project: Project
  vocals: Vocals
  composing: boolean
  onWriteMelody: () => void
  onWriteLyrics: () => void
}

const mb = (bytes: number) => Math.round(bytes / 1e6)
const SIZE = mb(DOWNLOAD_SIZE)

/** A computer voice that sings the lyrics, to learn a melody from before singing it yourself. */
export function GuideVoice({ project, vocals, composing, onWriteMelody, onWriteLyrics }: Props) {
  const [voice, setVoice] = useState<VoiceId>('aria')
  const { voices } = vocals
  const melody = vocalMelody(flatten(project)).length
  const working = vocals.work.text && !vocals.work.take
  const wanting = voices.ready === false && voices.bytes === null

  return (
    <details className="fold guide">
      <summary>Have a computer voice sing it first</summary>
      <p>It sings your lyrics on the Vocal melody, so you can learn the tune before you sing it yourself.</p>
      <div className="setup-row">
        <div className="seg" role="group" aria-label="Voice">
          {VOICES.map((v) => <button key={v} className={voice === v ? 'on' : ''} aria-pressed={voice === v} title={CAST[v].about} onClick={() => setVoice(v)}>{CAST[v].name}</button>)}
        </div>
        {!project.lyrics.trim() ? <button onClick={onWriteLyrics}>Write some lyrics first</button>
          : !melody ? <button onClick={onWriteMelody} disabled={composing}>{composing ? 'Writing the melody…' : 'Write a melody first'}</button>
          : working ? <span className="vocal-status" role="status"><span className="spinner" /> {vocals.work.text} <button className="link" onClick={vocals.cancel}>Cancel</button></span>
          : voices.ready ? <button className="primary" onClick={() => void vocals.generate(voice)}>Sing it</button> : null}
        <span className="guide-about">{CAST[voice].about}</span>
      </div>

      {voices.bytes !== null && (
        <div className="guide-load">
          <progress max={DOWNLOAD_SIZE} value={voices.bytes} aria-label="Downloading the voices" />
          <span>{mb(voices.bytes)} of {SIZE} MB</span>
          <button className="link" onClick={voices.stop}>Cancel</button>
        </div>
      )}
      {wanting && (
        <div className="guide-load">
          <p>The voices are a download of {SIZE} MB, once. They stay on this computer, work without the internet after that, and your lyrics never leave it.</p>
          <button className="primary" onClick={() => void voices.download()}>{voices.part ? `Carry on downloading (${mb(voices.part)} of ${SIZE} MB here)` : `Download the voices (${SIZE} MB)`}</button>
        </div>
      )}
      {voices.problem && <p className="error-text" role="alert">{voices.problem}</p>}
      {(wanting || voices.problem) && !!melody && !!project.lyrics.trim() && !working && (
        <p className="guide-note">Or use the <button className="link" onClick={() => void vocals.generate(voice, true)}>old synthetic voice</button>. It needs no download, but the words are hard to make out.</p>
      )}
      {voices.ready && (
        <p className="guide-note">
          These are AI voices, made on this computer with Kokoro, an open model.
          {' '}<button className="link" disabled={!!working} onClick={() => void voices.remove()}>Remove the download ({SIZE} MB)</button>
        </p>
      )}
    </details>
  )
}
