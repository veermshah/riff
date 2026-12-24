import { useState } from 'react'
import { flatten, type Project } from '@shared/project'
import { VOICES, type VoiceId } from '@shared/song'
import { VOICE_PRESETS } from '@shared/vocals/sing'
import { vocalMelody } from '@shared/vocals/tune'
import { voiceName, type Vocals } from '../hooks/useVocals'

interface Props {
  project: Project
  vocals: Vocals
  composing: boolean
  onWriteMelody: () => void
  onWriteLyrics: () => void
}

/** A computer voice that sings the lyrics, to learn a melody from before singing it yourself. */
export function GuideVoice({ project, vocals, composing, onWriteMelody, onWriteLyrics }: Props) {
  const [voice, setVoice] = useState<VoiceId>('aria')
  const melody = vocalMelody(flatten(project)).length
  const working = vocals.work.text && !vocals.work.take
  return (
    <details className="fold">
      <summary>Have a computer voice sing it first</summary>
      <p>It sings your lyrics on the Vocal melody, so you can hear the tune before you sing it yourself.</p>
      <div className="setup-row">
        <div className="seg">
          {VOICES.map((v) => <button key={v} className={voice === v ? 'on' : ''} title={VOICE_PRESETS[v].label} onClick={() => setVoice(v)}>{voiceName(v)}</button>)}
        </div>
        {!project.lyrics.trim() ? <button onClick={onWriteLyrics}>Write some lyrics first</button>
          : !melody ? <button onClick={onWriteMelody} disabled={composing}>{composing ? 'Writing the melody…' : 'Write a melody first'}</button>
          : working ? <span className="vocal-status"><span className="spinner" /> {vocals.work.text} <button className="link" onClick={vocals.cancel}>Cancel</button></span>
          : <button onClick={() => void vocals.generate(voice)}>Sing it</button>}
      </div>
    </details>
  )
}
