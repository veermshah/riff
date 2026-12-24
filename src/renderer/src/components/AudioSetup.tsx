import { useEffect, useState } from 'react'
import type { AudioSettings } from '../hooks/useAudioPrefs'
import type { Recorder } from '../hooks/useRecorder'
import { canPickOutput, latencyKey, type AudioPrefs } from '../lib/audioDevices'
import { testLatency, testRoom, testSpeakers } from '../lib/soundcheck'
import { CloseIcon } from './Icons'
import { Meter } from './Meter'

interface Props {
  audio: AudioSettings
  recorder: Recorder
  onClose: () => void
}

const ms = (s: number) => `${Math.round(s * 1000)} ms`

/** Everything between your voice and the song: devices, delay, room and headphones. */
export function AudioSetup({ audio, recorder, onClose }: Props) {
  const { prefs, change, devices } = audio
  const [busy, setBusy] = useState<'' | 'latency' | 'room'>('')
  const [timing, setTiming] = useState('')
  const [room, setRoom] = useState('')
  const measured = prefs.latency[latencyKey(prefs)]
  const mic = recorder.mic()

  // The meter needs the microphone, so opening this screen asks for it.
  useEffect(() => {
    const was = mic.active
    if (!was) void recorder.openMic().catch((err: Error) => recorder.setError(err.message))
    return () => { if (!was) recorder.closeMic() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const pick = (patch: Partial<AudioPrefs>) => {
    recorder.setError('')
    setTiming('')
    setRoom('')
    change(patch)
  }

  const runLatency = async () => {
    setBusy('latency')
    setTiming('')
    try {
      const r = await testLatency(prefs)
      if (r.ok) change({ latency: { ...prefs.latency, [latencyKey(prefs)]: r.seconds } })
      setTiming(r.ok
        ? `Your setup is ${ms(r.seconds)} late, and Riff now takes that off every recording.`
        : r.reason === 'not-heard'
          ? "The microphone didn't hear the test sound. Turn the volume up and hold your headphones right against the mic."
          : 'The delay kept changing, which usually means Bluetooth or a busy computer. Use wired headphones and try again.')
    } catch (err) {
      setTiming(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy('')
    }
  }

  const runRoom = async () => {
    setBusy('room')
    setRoom('')
    try {
      const { db, verdict } = await testRoom(prefs)
      setRoom(`${db} dB. ${verdict === 'quiet' ? 'Nice and quiet.' : verdict === 'fine' ? 'Good enough. Singing closer to the mic makes it better still.' : 'That will be heard behind your voice. Turn off fans, close windows, and get closer to the mic.'}`)
    } catch (err) {
      setRoom(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy('')
    }
  }

  const gone = prefs.input && devices.named && !devices.inputs.some((d) => d.id === prefs.input)

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal wide setup" role="dialog" aria-label="Audio setup" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>Audio setup</h2>
          <span className="spacer" />
          <button className="icon" onClick={onClose} title="Close" aria-label="Close"><CloseIcon /></button>
        </div>

        <section>
          <h3>Microphone</h3>
          <select aria-label="Microphone" value={prefs.input} onChange={(e) => pick({ input: e.target.value, channel: 0 })}>
            <option value="">System default</option>
            {gone && <option value={prefs.input}>Your last microphone (not connected)</option>}
            {devices.inputs.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
          {(mic.channels > 1 || prefs.channel !== 0) && (
            <div className="setup-row">
              <span>Input on the interface</span>
              <div className="seg">
                {Array.from({ length: Math.max(2, mic.channels) }, (_, i) => (
                  <button key={i} className={prefs.channel === i ? 'on' : ''} onClick={() => pick({ channel: i })}>{i + 1}</button>
                ))}
                <button className={prefs.channel === -1 ? 'on' : ''} onClick={() => pick({ channel: -1 })}>All</button>
              </div>
            </div>
          )}
          <Meter level={recorder.level} wide />
          <small>Sing your loudest line. The bar should reach the marked part without lighting “Too loud”. Set this with the gain knob on your interface or in your system’s sound settings.</small>
          {recorder.error && <p className="error-text">{recorder.error}</p>}
          <div className="setup-row">
            <button onClick={runRoom} disabled={!!busy}>{busy === 'room' ? 'Stay quiet for 3 seconds…' : 'Check room noise'}</button>
            <span>{room}</span>
          </div>
        </section>

        <section>
          <h3>Listening</h3>
          <div className="seg">
            <button className={prefs.listening === 'headphones' ? 'on' : ''} onClick={() => pick({ listening: 'headphones' })}>Headphones</button>
            <button className={prefs.listening === 'speakers' ? 'on' : ''} onClick={() => pick({ listening: 'speakers' })}>Speakers</button>
          </div>
          <small>
            {prefs.listening === 'headphones'
              ? 'Your voice is recorded untouched. Use wired headphones: Bluetooth adds a long delay.'
              : 'The music is removed from your recording as well as possible, which costs some voice quality. Headphones sound better.'}
          </small>
          {canPickOutput() && (
            <select aria-label="Output" value={prefs.output} onChange={(e) => pick({ output: e.target.value })}>
              <option value="">System default output</option>
              {devices.outputs.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          )}
          <div className="setup-row"><button onClick={() => void testSpeakers()}>Test left and right</button></div>
        </section>

        <section>
          <h3>Timing</h3>
          <p>Sound takes a moment to get out of your headphones and back in through the mic. Measure it once so your takes land on the beat: hold one side of your headphones against the microphone, then press the button.</p>
          <div className="setup-row">
            <button className={measured === undefined ? 'primary' : ''} onClick={runLatency} disabled={!!busy}>{busy === 'latency' ? 'Listening…' : measured === undefined ? 'Measure the delay' : 'Measure again'}</button>
            <span>{timing || (measured !== undefined ? `Measured: ${ms(measured)}` : 'Not measured yet, so Riff uses the computer’s own estimate.')}</span>
          </div>
          <div className="setup-grid">
            <label>
              Latency
              <select value={prefs.buffer} onChange={(e) => pick({ buffer: e.target.value as AudioPrefs['buffer'] })}>
                <option value="interactive">Lowest delay</option>
                <option value="balanced">Balanced</option>
                <option value="playback">Safest (if you hear crackles)</option>
              </select>
            </label>
            <label>
              Sample rate
              <select value={prefs.sampleRate} onChange={(e) => pick({ sampleRate: +e.target.value })}>
                <option value={0}>Same as the device</option>
                {[44100, 48000, 88200, 96000].map((r) => <option key={r} value={r}>{r / 1000} kHz</option>)}
              </select>
            </label>
          </div>
        </section>

        <section>
          <h3>While you record</h3>
          <div className="setup-row">
            <span>Count-in</span>
            <div className="seg">
              {[0, 1, 2].map((n) => <button key={n} className={prefs.countIn === n ? 'on' : ''} onClick={() => change({ countIn: n })}>{n === 0 ? 'Off' : n === 1 ? '1 bar' : `${n} bars`}</button>)}
            </div>
            <label className="check"><input type="checkbox" checked={prefs.click} onChange={(e) => change({ click: e.target.checked })} /> Keep clicking</label>
          </div>
          <div className="setup-grid">
            <Level label="Music" value={prefs.musicVolume} onChange={(musicVolume) => change({ musicVolume })} />
            <Level label="Click" value={prefs.clickVolume} onChange={(clickVolume) => change({ clickVolume })} />
            <Level label="Your voice" value={prefs.voiceVolume} disabled={!prefs.monitor || prefs.listening === 'speakers'} onChange={(voiceVolume) => change({ voiceVolume })} />
          </div>
          <label className="check">
            <input type="checkbox" checked={prefs.monitor && prefs.listening === 'headphones'} disabled={prefs.listening === 'speakers'} onChange={(e) => change({ monitor: e.target.checked })} />
            Hear yourself through Riff
          </label>
          {prefs.listening === 'headphones' && (
            <small>If your interface has a “direct monitor” switch, use that instead and leave this off. It has no delay at all.</small>
          )}
        </section>
      </div>
    </div>
  )
}

const Level = ({ label, value, disabled, onChange }: { label: string; value: number; disabled?: boolean; onChange: (v: number) => void }) => (
  <label>
    {label}
    <input type="range" min={0} max={1} step={0.01} value={value} disabled={disabled} onChange={(e) => onChange(+e.target.value)} />
  </label>
)
