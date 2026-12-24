import { useRef, useState } from 'react'
import { MAX_LANES, newLane, songSeconds, stepSeconds, type Project } from '@shared/project'
import { STEPS_PER_BAR } from '@shared/song'
import type { AudioSettings } from '../hooks/useAudioPrefs'
import type { Edit } from '../hooks/useProject'
import type { Player } from '../hooks/usePlayer'
import type { Recorder } from '../hooks/useRecorder'
import type { Takes } from '../hooks/useTakes'
import type { Vocals } from '../hooks/useVocals'
import { latencyKey } from '../lib/audioDevices'
import { clock } from '../lib/format'
import { CloseIcon, SlidersIcon } from './Icons'
import { BackingPanel } from './BackingPanel'
import { GuideVoice } from './GuideVoice'
import { HearYourself, useLiveTune } from './HearYourself'
import { LaneRow } from './LaneRow'
import { Meter } from './Meter'
import { SingAlong } from './SingAlong'
import { Playhead, SongStrip, useBarWidth } from './SongStrip'
import { Ruler } from './Timeline'

interface Props {
  project: Project
  player: Player
  edit: Edit
  takes: Takes
  vocals: Vocals
  recorder: Recorder
  audio: AudioSettings
  composing: boolean
  selected: string | null
  onSelect: (id: string | null) => void
  onSetup: () => void
  onImport: () => void
  onWriteMelody: () => void
  onWriteLyrics: () => void
}

const barOf = (step: number) => Math.floor(step / STEPS_PER_BAR) + 1

/** Your voice over the whole song: record, stack takes, and pick the best parts. */
export function RecordTab(props: Props) {
  const { project, player, edit, takes, vocals, recorder, audio, selected, onSelect } = props
  const [loop, setLoop] = useState(false)
  const [zoom, setZoom] = useState(1)
  const scroller = useRef<HTMLDivElement>(null)
  const barW = useBarWidth(scroller, project, player, zoom)
  const { region, cursor, slot, total } = player
  // Doubles and harmonies are made from a lead, never sung into.
  const vocalLanes = project.lanes.filter((l) => l.kind === 'vocal' && !l.follows)
  // Record onto the selected vocal track, or the last one that holds your own singing.
  const target = vocalLanes.find((l) => l.id === selected) ?? vocalLanes.filter((l) => !l.takes.some((t) => t.kind !== 'recorded')).at(-1)
  const range: [number, number] = region ?? [cursor, total]
  const { phase } = recorder
  // Tuned the way the next take will be.
  useLiveTune(project, target?.takes.at(-1)?.tune, recorder, audio.prefs.tuneMonitor)
  const measured = audio.prefs.latency[latencyKey(audio.prefs)] !== undefined

  const addLane = () => {
    const names = vocalLanes.map((l) => l.name)
    const name = !names.length ? 'Lead vocal' : names.includes('Backing vocal') ? `Backing vocal ${names.length}` : 'Backing vocal'
    const lane = newLane(name, 'vocal')
    edit((p) => ({ ...p, lanes: [...p.lanes, lane] }))
    onSelect(lane.id)
  }

  const record = () => void recorder.start({ range, loop: loop && !!region, lane: target?.id })

  const label = phase === 'opening' ? 'Opening the mic…'
    : phase === 'countin' ? `Count-in, ${recorder.beat || 1}`
    : phase === 'recording' ? 'Stop'
    : phase === 'saving' ? 'Saving…' : 'Record'

  return (
    <>
      <div className="rec-bar">
        <button className={`rec big${phase === 'countin' || phase === 'recording' ? ' on' : ''}`} disabled={phase === 'opening' || phase === 'saving'} onClick={phase === 'idle' ? record : recorder.stop} title="Record (R)">
          <span className="rec-dot" /> {label}
        </button>
        <div className="rec-what">
          <span>
            {region ? <>Bars <b>{barOf(range[0])} to {barOf(range[1] - 1)}</b></> : cursor === 0 ? 'The whole song' : <>From bar <b>{barOf(cursor)}</b></>}
            {' '}on {target ? <b>{target.name}</b> : 'a new track'}, {clock((range[1] - range[0]) * stepSeconds(project.bpm))}
            {loop && region && recorder.busy && `, take ${recorder.takes + 1}`}
          </span>
          <div className="rec-range">
            {region
              ? <button className="link" disabled={recorder.busy} onClick={() => player.setRegion(null)}><CloseIcon /> Clear selection</button>
              : <button className="link" disabled={recorder.busy} onClick={() => player.setRegion([slot.from, slot.to])}>Only the {slot.section.name}</button>}
            <label className="check" title="Goes round and round, and keeps every pass as its own take">
              <input type="checkbox" checked={loop} disabled={recorder.busy} onChange={(e) => {
                setLoop(e.target.checked)
                if (e.target.checked && !region) player.setRegion([slot.from, slot.to])
              }} /> Loop and stack takes
            </label>
          </div>
        </div>
        <span className="spacer" />
        {recorder.micOn && <Meter level={recorder.level} />}
        <button onClick={props.onSetup} disabled={recorder.busy} title="Microphone, headphones, timing"><SlidersIcon /> Audio setup</button>
      </div>
      <div className="rec-hear"><HearYourself audio={audio} recorder={recorder} compact /></div>
      {recorder.error && <p className="notice error-text">{recorder.error} <button className="link" onClick={() => recorder.setError('')}>OK</button></p>}
      {!measured && !recorder.error && !recorder.busy && (
        <p className="notice">
          {project.lanes.some((l) => l.takes.some((t) => t.kind === 'recorded'))
            ? <>Riff doesn’t know the delay of this mic and output yet, so your takes may land a little late. <button className="link" onClick={props.onSetup}>Measure it</button> once.</>
            : <>First time with this mic? <button className="link" onClick={props.onSetup}>Check your sound and timing</button> so your takes land on the beat.</>}
        </p>
      )}
      <SingAlong project={project} player={player} onWriteMelody={props.composing || recorder.busy ? null : props.onWriteMelody} onEditLyrics={props.onWriteLyrics} />
      <div className="sheet">
        <main className="arrange">
          <BackingPanel onImport={props.onImport} />
          <div className="timeline" ref={scroller}>
            <div className="timeline-inner" style={{ width: Math.ceil((total / STEPS_PER_BAR) * barW) }}>
              <SongStrip project={project} player={player} barW={barW} edit={edit} playhead={false} />
              <Ruler player={player} barW={barW} />
              {project.lanes.map((l) => (
                <LaneRow
                  key={l.id}
                  project={project}
                  lane={l}
                  player={player}
                  barW={barW}
                  takes={takes}
                  vocals={vocals}
                  edit={edit}
                  selected={selected === l.id}
                  onSelect={() => onSelect(selected === l.id ? null : l.id)}
                />
              ))}
              <Playhead player={player} barW={barW} />
            </div>
          </div>
          {!project.lanes.length && <p className="lane-empty">Press Record and sing. Your takes appear here, under the part of the song you sang them to.</p>}
          <div className="lane-actions">
            <button onClick={addLane} disabled={recorder.busy || project.lanes.length >= MAX_LANES} title={project.lanes.length >= MAX_LANES ? `A song can have ${MAX_LANES} audio tracks. Delete one to add another.` : undefined}>Add a vocal track</button>
            <button onClick={props.onImport} disabled={recorder.busy} title="Put any audio file on the timeline">Import audio</button>
            <span className="spacer" />
            {songSeconds(project) > 20 && (
              <div className="stepper">
                <button onClick={() => setZoom((z) => Math.max(1, z / 1.5))} disabled={zoom <= 1} title="Zoom out" aria-label="Zoom out">−</button>
                <span>Zoom</span>
                <button onClick={() => setZoom((z) => Math.min(12, z * 1.5))} disabled={zoom >= 12} title="Zoom in" aria-label="Zoom in">+</button>
              </div>
            )}
          </div>
          <GuideVoice project={project} vocals={vocals} composing={props.composing} onWriteMelody={props.onWriteMelody} onWriteLyrics={props.onWriteLyrics} />
        </main>
      </div>
    </>
  )
}
