import { lazy, Suspense, useCallback, useState } from 'react'
import { deleteTake, hearTake, layout, placesOf, slipTake, stepSeconds, type Lane, type Project, type Take } from '@shared/project'
import { STEPS_PER_BAR, VOICES } from '@shared/song'
import { canLead } from '@shared/voiceLanes'
import { useHomes } from '../hooks/useAccount'
import type { Player } from '../hooks/usePlayer'
import type { Edit } from '../hooks/useProject'
import type { Takes } from '../hooks/useTakes'
import type { Vocals } from '../hooks/useVocals'
import { voiceName } from '../lib/guideVoice'
import { INK } from '../lib/colors'
import { CloseIcon } from './Icons'
import { drawWave, snapFor, TimelineCanvas, useSweep } from './Timeline'
import { TuneControls, VoiceControls } from './TuneControls'

const PitchEditor = lazy(() => import('./PitchEditor').then((m) => ({ default: m.PitchEditor })))

interface Props {
  project: Project
  lane: Lane
  player: Player
  barW: number
  takes: Takes
  vocals: Vocals
  edit: Edit
  selected: boolean
  onSelect: () => void
}

/** Seconds. Small enough to feel, too small to hear as a jump. */
const NUDGE = 0.005
const VOICE_INK = '#ffcbe6'
const MUSIC_INK = '#ffe08a'
const paper = (a: number) => `rgba(243, 239, 230, ${a})`

/** Loudest point of a take, so quiet recordings are still visible. */
const scaleOf = (peaks: Float32Array | undefined) => {
  let m = 0
  for (const v of peaks ?? []) if (v > m) m = v
  return m > 0.02 ? 0.95 / m : 1
}

/** One strip of audio across the song: what you hear on top, every take underneath. */
export function LaneRow({ project, lane, player, barW, takes, vocals, edit, selected, onSelect }: Props) {
  const [pickedTake, setPickedTake] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const ink = lane.kind === 'vocal' ? VOICE_INK : MUSIC_INK
  const stepSec = stepSeconds(project.bpm)
  const px = barW / STEPS_PER_BAR
  const width = player.total * px
  const update = (patch: Partial<Lane>, record = true) => edit((p) => ({ ...p, lanes: p.lanes.map((l) => (l.id === lane.id ? { ...l, ...patch } : l)) }), record)
  const mapLane = (fn: (l: Lane) => Lane) => edit((p) => ({ ...p, lanes: p.lanes.map((l) => (l.id === lane.id ? fn(l) : l)) }))
  const take = lane.takes.find((t) => t.id === pickedTake) ?? lane.takes.find((t) => t.id === lane.clips[0]?.take) ?? lane.takes.at(-1)
  const lost = lane.takes.filter((t) => t.kind !== 'derived' && takes.missing.has(t.id)).map((t) => t.id)
  const homes = useHomes(lost)

  const draw = useCallback((g: CanvasRenderingContext2D, w: number, h: number) => {
    grid(g, project, px, h)
    for (const c of lane.clips) {
      const x = c.start * px
      const cw = Math.min(w - x, (c.length / stepSec) * px)
      g.fillStyle = paper(0.14)
      g.fillRect(x, 1, cw, h - 2)
      const peaks = takes.peaks[c.take]
      if (!peaks) continue
      g.fillStyle = ink
      drawWave(g, peaks, c.offset, cw / px * stepSec, x, cw, h, scaleOf(peaks))
      g.fillStyle = INK.paper
      if (c.start > 0) g.fillRect(x, 1, 1, h - 2)
    }
  }, [project, lane.clips, px, stepSec, takes.peaks, ink])

  const badge = lane.takes.length === 0 ? 'Nothing recorded yet' : lane.follows ? 'Made from your voice' : lane.kind === 'music' ? 'Audio' : lane.takes[0].kind === 'generated' ? (lane.takes[0].singer ? 'AI voice' : 'Synthetic voice') : lane.takes.length === 1 ? '1 take' : `${lane.takes.length} takes`

  return (
    <div className={`track lane${selected ? ' selected' : ''}${lane.muted ? ' muted' : ''}`}>
      <div className="track-head" onClick={onSelect}>
        <span className="swatch" style={{ background: ink }} />
        <input className="track-name" value={lane.name} aria-label="Track name" onClick={(e) => e.stopPropagation()} onChange={(e) => update({ name: e.target.value }, false)} />
        <span className="badge">{vocals.work.take && lane.takes.some((t) => t.id === vocals.work.take) ? vocals.work.text : badge}</span>
        {lost.length > 0 && <span className="badge warn" title="Recordings stay on the computer they were made on. Open the project file from that computer to bring them along.">{homes.length ? `Recording is on ${homes.join(' and ')}` : 'Recording not on this computer'}</span>}
        <div className="track-buttons" onClick={(e) => e.stopPropagation()}>
          <button className={`toggle${lane.muted ? ' on' : ''}`} title="Mute" onClick={() => update({ muted: !lane.muted })}>M</button>
          <button className={`toggle solo${player.solo.has(lane.id) ? ' on' : ''}`} title="Solo" onClick={() => player.toggleSolo(lane.id)}>S</button>
          <input type="range" min={0} max={1} step={0.01} value={lane.volume} title={`Volume ${Math.round(lane.volume * 100)}%`} aria-label="Volume" onChange={(e) => update({ volume: +e.target.value }, false)} />
          <button className="icon" title="Delete this track" aria-label="Delete track" onClick={() => edit((p) => ({ ...p, lanes: p.lanes.filter((l) => l.id !== lane.id) }))}><CloseIcon /></button>
        </div>
      </div>
      <TimelineCanvas width={width} height={58} draw={draw} onClick={onSelect} />
      {selected && lane.takes.length > 0 && (
        <>
          {lane.follows && <p className="takes-help">Made from your own singing, not by AI. It follows the lead: change its takes or tuning and this changes too.</p>}
          {!lane.follows && lane.takes.length > 1 && <p className="takes-help">Drag across a take to use that part of it. Riff blends the joins.</p>}
          {!lane.follows && [...lane.takes].reverse().map((t) => (
            <TakeRow
              key={t.id}
              take={t}
              lane={lane}
              project={project}
              player={player}
              barW={barW}
              ink={ink}
              peaks={takes.peaks[t.id]}
              selected={t.id === take?.id}
              onSelect={() => setPickedTake(t.id)}
              onRename={(name) => vocals.updateTake(t.id, { name }, false)}
              onUse={(from, to) => mapLane((l) => hearTake(l, t.id, from, to, stepSec))}
              onDelete={() => mapLane((l) => deleteTake(l, t.id))}
            />
          ))}
          {take?.kind === 'recorded' && (
            <div className="vocal-settings">
              <span>Timing of {take.name}</span>
              <div className="seg">
                <button onClick={(e) => mapLane((l) => slipTake(l, take.id, e.shiftKey ? -0.001 : -NUDGE, stepSec))} title="Move this take 5 ms earlier. With Shift: 1 ms">Earlier</button>
                <button onClick={(e) => mapLane((l) => slipTake(l, take.id, e.shiftKey ? 0.001 : NUDGE, stepSec))} title="Move this take 5 ms later. With Shift: 1 ms">Later</button>
              </div>
              <small>5 ms a click. If you sound late, move it earlier.</small>
            </div>
          )}
          {take?.kind === 'recorded' && <TuneControls project={project} take={take} onTune={(tune, settled) => vocals.retune(take.id, { tune }, settled)} onEditNotes={() => setEditing(true)} />}
          {canLead(lane) && <VoiceControls project={project} lane={lane} edit={edit} />}
          {editing && take?.kind === 'recorded' && (
            <Suspense fallback={null}><PitchEditor project={project} lane={lane} take={take} player={player} vocals={vocals} onClose={() => setEditing(false)} /></Suspense>
          )}
          {take?.kind === 'generated' && (
            <div className="vocal-settings">
              <span>Voice</span>
              <div className="seg">
                {VOICES.map((v) => <button key={v} className={take.voice === v ? 'on' : ''} disabled={!!vocals.work.text} onClick={() => void vocals.revoice(take, v)}>{voiceName(v)}</button>)}
              </div>
              <button disabled={!!vocals.work.text} onClick={() => void vocals.revoice(take, take.voice ?? 'aria')} title="Sing it again on the current melody and tempo">Sing it again</button>
            </div>
          )}
        </>
      )}
    </div>
  )
}

function grid(g: CanvasRenderingContext2D, project: Project, px: number, h: number) {
  g.strokeStyle = paper(0.4)
  g.setLineDash([4, 4])
  for (const { from } of layout(project).slice(1)) {
    const x = Math.round(from * px) + 0.5
    g.beginPath()
    g.moveTo(x, 0)
    g.lineTo(x, h)
    g.stroke()
  }
  g.setLineDash([])
}

interface TakeProps {
  take: Take
  lane: Lane
  project: Project
  player: Player
  barW: number
  ink: string
  peaks: Float32Array | undefined
  selected: boolean
  onSelect: () => void
  onRename: (name: string) => void
  onUse: (from: number, to: number) => void
  onDelete: () => void
}

function TakeRow({ take, lane, project, player, barW, ink, peaks, selected, onSelect, onRename, onUse, onDelete }: TakeProps) {
  const px = barW / STEPS_PER_BAR
  const stepSec = stepSeconds(project.bpm)
  const width = player.total * px
  const { sweep, handlers } = useSweep(barW, snapFor(barW), player.total, (r) => { onSelect(); onUse(...r) }, onSelect)

  const draw = useCallback((g: CanvasRenderingContext2D, w: number, h: number) => {
    for (const { start, offset, length } of placesOf(take)) {
      const x = start * px
      const tw = Math.min(w - x, (length / stepSec) * px)
      g.fillStyle = paper(0.45)
      if (peaks && tw > 0) drawWave(g, peaks, offset, (tw / px) * stepSec, x, tw, h, scaleOf(peaks))
    }
    // The parts you hear.
    for (const c of lane.clips) {
      if (c.take !== take.id) continue
      const cx = c.start * px
      const cw = Math.min(w - cx, (c.length / stepSec) * px)
      g.fillStyle = paper(0.16)
      g.fillRect(cx, 0, cw, h)
      g.fillStyle = ink
      if (peaks) drawWave(g, peaks, c.offset, (cw / px) * stepSec, cx, cw, h, scaleOf(peaks))
    }
  }, [take, lane.clips, px, stepSec, peaks, ink])

  return (
    <div className={`take${selected ? ' on' : ''}`}>
      <div className="take-head">
        <input value={take.name} aria-label="Take name" onFocus={onSelect} onChange={(e) => onRename(e.target.value)} />
        <button className="link" onClick={() => { onSelect(); onUse(0, player.total) }}>Use all of it</button>
        <button className="link" onClick={onDelete}>Delete</button>
      </div>
      <div className="take-wave" style={{ width }} {...handlers}>
        <TimelineCanvas width={width} height={34} draw={draw} />
        {sweep && <div className="region" style={{ left: sweep[0] * px, width: (sweep[1] - sweep[0]) * px }} />}
      </div>
    </div>
  )
}
