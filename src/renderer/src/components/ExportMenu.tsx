import { useState } from 'react'
import type { FileKind } from '@shared/ipc'
import { songToMidi } from '@shared/midi'
import { flatten } from '@shared/project'
import { useStudio } from '../hooks/studio'
import { api, store } from '../lib/api'
import { encodeAudio, FORMATS, type AudioFormat } from '../lib/encode'
import { renderMaster } from '../lib/master'
import { renderStems } from '../lib/stems'
import '../styles/mix.css'

const MIDI_FILE: FileKind = { label: 'MIDI', ext: ['mid'] }
const ZIP_FILE: FileKind = { label: 'Stems', ext: ['zip'] }
const KEY = 'riff.export'

const CHOICES: [AudioFormat, string, string][] = [
  ['mp3', 'MP3', 'Small enough to send to a friend. 320 kbps.'],
  ['wav16', 'WAV', 'What distributors ask for. 16-bit, 44.1 kHz.'],
  ['wav24', 'WAV 24', 'Every detail, for a mixing or mastering engineer. 24-bit, 44.1 kHz.'],
  ['flac', 'FLAC', 'As good as 24-bit WAV at half the size.']
]

interface Props {
  close: () => void
  empty: boolean
  onSaveFile: () => void
  onOpenFile: () => void
  onImportMidi: () => void
}

/** Everything that takes a song out of Riff, or brings one in. */
export function ExportMenu({ close, empty, onSaveFile, onOpenFile, onImportMidi }: Props) {
  const { project, latest, takes, recorder, work, working } = useStudio()
  const [format, setFormat] = useState<AudioFormat>(() => {
    const saved = store.get(KEY)
    return CHOICES.some(([id]) => id === saved) ? (saved as AudioFormat) : 'wav16'
  })
  const [mastered, setMastered] = useState(true)
  const busy = !!working || recorder.busy

  const pick = (id: AudioFormat) => {
    setFormat(id)
    store.set(KEY, id)
  }

  const audio = () => work('Making your song file…', async (ctl) => {
    const song = latest.current
    const { signal, onProgress = () => {} } = ctl
    // Turning sound into an MP3 lifts its peaks a little, so it starts from a lower ceiling.
    const master = format === 'mp3' ? { ...song.master, ceiling: song.master.ceiling - 1 } : song.master
    const made = await renderMaster({ ...song, master }, takes.buffers, { unmastered: !mastered, signal, onProgress: (d) => onProgress(d * 0.85) })
    const file = await encodeAudio(made.audio, format, { tags: { title: song.title, artist: song.release.artist }, last: true, signal, onProgress: (d) => onProgress(0.85 + d * 0.15) })
    const path = await api.saveFile(file, song.title, FORMATS[format])
    if (!path) return null
    const loud = Number.isFinite(made.loudness.integrated) ? ` at ${made.loudness.integrated.toFixed(1)} LUFS` : ''
    if (made.report?.short) return `Saved ${path}${loud}. That is quieter than planned because some hits stand far above the rest. The Mix tab says what to do.`
    if (made.turnedDown) return `Saved ${path}${loud}, turned down ${made.turnedDown.toFixed(1)} dB so it doesn't distort.`
    return `Saved ${path}${loud}`
  }, true)

  const stems = () => work('Making stems…', async (ctl) => {
    const song = latest.current
    const made = await renderStems(song, takes.buffers, ctl)
    const path = await api.saveFile(made.zip, `${song.title} stems`, ZIP_FILE)
    const lower = made.turnedDown ? ` Each is ${made.turnedDown.toFixed(1)} dB lower than in Riff so none of them distorts.` : ''
    return path && `Saved ${path} with ${made.count} ${made.format === 'flac' ? 'FLAC' : 'WAV'} file${made.count === 1 ? '' : 's'}.${lower}`
  }, true)

  const midi = () => work('Writing MIDI…', async () => {
    const path = await api.saveFile(songToMidi(flatten(latest.current), 1), latest.current.title, MIDI_FILE)
    return path && `Saved ${path}`
  })

  const item = (title: string, text: string, run: () => void, off = empty) => (
    <button disabled={off || busy} onClick={() => { close(); run() }}><strong>{title}</strong><span>{text}</span></button>
  )
  return (
    <div className="menu export-menu">
      <div className="export-song">
        <div className="seg small" role="group" aria-label="File type">
          {CHOICES.map(([id, name]) => <button key={id} className={format === id ? 'on' : ''} aria-pressed={format === id} onClick={() => pick(id)}>{name}</button>)}
        </div>
        <p>{CHOICES.find(([id]) => id === format)![2]}</p>
        <label className="check">
          <input type="checkbox" checked={mastered} onChange={(e) => setMastered(e.target.checked)} />
          <span>Mastered: as loud as other songs on Spotify</span>
        </label>
        <button className="primary" disabled={empty || busy} onClick={() => { close(); void audio() }}>Download audio</button>
      </div>
      <hr />
      {item('Download stems', 'Each track as its own file, for another studio or a remix', stems)}
      {item('Download MIDI', 'Open the notes in GarageBand, Ableton, FL…', midi, !project.parts.length)}
      {item('Save project file', 'A copy with your recordings, to reopen in Riff', onSaveFile)}
      <hr />
      {item('Open project file…', 'Adds it to your songs', onOpenFile, false)}
      {item('Import MIDI…', 'Turns a .mid file into a new song', onImportMidi, false)}
    </div>
  )
}
