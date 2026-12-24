import { useEffect, useState } from 'react'
import type { Project } from '@shared/project'
import { DEFAULT_TUNE, type TuneSettings } from '@shared/song'
import { scaleOf } from '@shared/vocals/tune'
import type { AudioSettings } from '../hooks/useAudioPrefs'
import type { Recorder } from '../hooks/useRecorder'
import { latencyKey, reportedLatency } from '../lib/audioDevices'
import '../styles/tune.css'

/** More than this and singers start to drag or drift off. */
const TOO_LATE = 0.015

/** Keeps the live tuning in step with the song and with how the next take will be tuned. */
export function useLiveTune(project: Project, tune: TuneSettings = DEFAULT_TUNE, recorder: Recorder, on: boolean) {
  const { micOn, mic } = recorder
  const { notes, strength, speed, followMelody } = tune
  const { key } = project
  useEffect(() => {
    mic().setLive({ on, scale: scaleOf({ key }, { notes }), strength: tune.on ? strength : 1, speed: Math.min(speed, 0.06), follow: followMelody })
  }, [mic, micOn, on, key, notes, strength, speed, followMelody, tune.on])
}

/** Hearing your own voice while you sing, plain or tuned, and how late it reaches you. */
export function HearYourself({ audio, recorder, compact }: { audio: AudioSettings; recorder: Recorder; compact?: boolean }) {
  const { prefs, change } = audio
  const { micOn, mic } = recorder
  const on = prefs.monitor && prefs.listening === 'headphones'
  const tuned = on && prefs.tuneMonitor
  const [delay, setDelay] = useState<{ card: number; added: number; measured: boolean } | null>(null)

  useEffect(() => {
    if (!on || !micOn) return setDelay(null)
    const look = () => {
      const measured = prefs.latency[latencyKey(prefs)]
      setDelay({ card: measured ?? reportedLatency(mic().stream), added: tuned ? mic().added : 0, measured: measured !== undefined })
    }
    look()
    const id = window.setInterval(look, 500)
    return () => window.clearInterval(id)
  }, [on, tuned, micOn, mic, prefs])

  if (compact && prefs.listening !== 'headphones') return null
  const ms = (s: number) => Math.round(s * 1000)
  const total = delay && delay.card + delay.added
  const late = total !== null && total > TOO_LATE

  return (
    <div className={`hear${compact ? ' compact' : ''}`}>
      <span className="hear-checks">
        <label className="check" title="Your voice in your headphones while you sing">
          <input type="checkbox" checked={on} disabled={prefs.listening === 'speakers'} onChange={(e) => change({ monitor: e.target.checked })} />
          {compact ? 'Hear yourself' : 'Hear yourself through Riff'}
        </label>
        <label className="check" title="Tunes only what you hear. The recording is kept clean, and you can tune it any way you like afterwards">
          <input type="checkbox" checked={tuned} disabled={!on} onChange={(e) => change({ tuneMonitor: e.target.checked })} />
          {compact ? 'Tuned' : 'Tuned while I sing'}
        </label>
      </span>
      {total !== null && (
        <small className={late ? 'late' : ''}>
          You hear yourself {delay!.measured ? '' : 'roughly '}{ms(total)} ms late{tuned && `, ${Math.max(1, ms(delay!.added))} of them from the tuning`}.
          {late && compact && ' That is hard to sing to. If your interface has a “direct monitor” switch, use that and turn this off.'}
          {late && !compact && ' That is hard to sing to. If your interface has a “direct monitor” switch, use it and turn this off: you hear your plain voice at once, and Riff still tunes the recording.'}
          {!delay!.measured && !compact && ' Measure the delay above to know for sure.'}
        </small>
      )}
      {!compact && prefs.listening === 'headphones' && !late && (
        <small>What is recorded is always your clean voice. If your interface has a “direct monitor” switch, that has no delay at all, but it can't tune what you hear.</small>
      )}
    </div>
  )
}
