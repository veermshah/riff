import { useRef } from 'react'
import { fitVoice } from '@shared/dsp/fitVoice'
import { STRAIGHT, type Feel } from '@shared/feel'
import { laneMix, partMix, presetOf, VOCAL_PRESETS, type ChannelMix, type VocalPreset } from '@shared/mixer'
import type { Lane, Part } from '@shared/project'
import { useStudio } from '../../hooks/studio'
import { colorFor } from '../../lib/colors'
import { SlidersIcon } from '../Icons'
import { Slider } from './Slider'

export type Item = { kind: 'part'; x: Part } | { kind: 'lane'; x: Lane }

interface Props {
  item: Item
  heard: boolean
  open: boolean
  onOpen: () => void
  /** Hands over the level bar, which is moved without redrawing the page. */
  bar: (id: string, el: HTMLElement | null) => void
}

/** A fader moves evenly in loudness, not in raw level; meters use the same scale. */
export const toFader = (level: number) => Math.sqrt(Math.max(0, Math.min(1, level)))
const fromFader = (at: number) => at * at
const signed = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1).replace(/\.0$/, '')} dB`
const share = (v: number) => (v <= 0 ? 'off' : `${Math.round(v * 100)}%`)
const hertz = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(1).replace(/\.0$/, '')} kHz` : `${Math.round(v)} Hz`)
const volume = (v: number) => (v <= 0.001 ? 'silent' : `${(20 * Math.log10(v)).toFixed(1).replace('-', '−')} dB`)
const leaning = (v: number, below: string, above: string) => (Math.abs(v) < 0.03 ? 'even' : `${Math.round(Math.abs(v) * 100)}% ${v < 0 ? below : above}`)
const side = (v: number) => (Math.abs(v) < 0.03 ? 'middle' : `${Math.round(Math.abs(v) * 100)}% ${v < 0 ? 'left' : 'right'}`)

/** One channel: level, place, mute and solo, with the rest of its sound a click away. */
export function Strip({ item, heard, open, onOpen, bar }: Props) {
  const { edit, player, project } = useStudio()
  const { x } = item
  const mix = item.kind === 'part' ? partMix(item.x) : laneMix(item.x)
  const plain = item.kind === 'part' ? partMix({ ...item.x, mix: undefined }) : laneMix({ ...item.x, mix: undefined })
  const voice = item.kind === 'lane' && item.x.kind === 'vocal'
  const fresh = useRef(true)
  const start = () => { fresh.current = true }

  const update = (patch: { volume?: number; muted?: boolean; mix?: Partial<ChannelMix>; feel?: Partial<Feel> }, undoable = true) => edit((p) => (item.kind === 'part'
    ? { ...p, parts: p.parts.map((o) => (o.id === x.id ? { ...o, ...patch } : o)) }
    : { ...p, lanes: p.lanes.map((o) => (o.id === x.id ? { ...o, ...patch } : o)) }), undoable)
  const drag = (patch: Parameters<typeof update>[0]) => {
    update(patch, fresh.current)
    fresh.current = false
  }
  const feel = item.kind === 'part' ? item.x.feel : undefined
  const changed = !!feel || (Object.keys(plain) as (keyof ChannelMix)[]).some((k) => k !== 'pan' && mix[k] !== plain[k])
  const preset = voice ? presetOf(mix) : undefined
  const ink = item.kind === 'part' ? colorFor(item.x.instrument) : voice ? '#ffcbe6' : '#ffe08a'

  return (
    <div className={`strip-row${heard ? '' : ' quiet'}${open ? ' open' : ''}`}>
      <div className="strip-name">
        <span className="swatch" style={{ background: ink }} />
        <span title={x.name}>{x.name}</span>
      </div>
      <div className="strip-switches">
        <button className={`toggle${x.muted ? ' on' : ''}`} aria-pressed={x.muted} title="Mute" aria-label={`Mute ${x.name}`} onClick={() => update({ muted: !x.muted })}>M</button>
        <button className={`toggle solo${player.solo.has(x.id) ? ' on' : ''}`} aria-pressed={player.solo.has(x.id)} title="Solo" aria-label={`Solo ${x.name}`} onClick={() => player.toggleSolo(x.id)}>S</button>
      </div>
      <div className="strip-fader">
        <div className="strip-level" aria-hidden="true"><i ref={(el) => bar(x.id, el)} style={{ background: ink }} /></div>
        <input
          type="range" min={0} max={1} step={0.005} value={toFader(x.volume)} aria-label={`${x.name} volume`} aria-valuetext={volume(x.volume)}
          onPointerDown={start} onKeyDown={start} onChange={(e) => drag({ volume: fromFader(+e.target.value) })}
        />
      </div>
      <output className="strip-db">{volume(x.volume)}</output>
      <label className="strip-pan" title="Left or right. Double-click for the middle.">
        <span aria-hidden="true">L</span>
        <input
          type="range" min={-1} max={1} step={0.02} value={mix.pan} aria-label={`${x.name} left or right`} aria-valuetext={side(mix.pan)}
          onPointerDown={start} onKeyDown={start} onDoubleClick={() => update({ mix: { ...x.mix, pan: 0 } })}
          onChange={(e) => drag({ mix: { ...x.mix, pan: +e.target.value } })}
        />
        <span aria-hidden="true">R</span>
      </label>
      <button className={`strip-more${open ? ' on' : ''}`} aria-expanded={open} aria-label={`Sound of ${x.name}`} onClick={onOpen}>
        <SlidersIcon /> {preset?.name ?? (changed ? 'Custom' : 'Sound')}
      </button>
      {open && (
        <div className="strip-sound">
          {voice && <Presets lane={x as Lane} current={preset} changed={changed} onMix={(m) => update({ mix: m })} />}
          <Sound mix={mix} plain={plain} bpm={project.bpm} audio={item.kind === 'lane'} onChange={(patch, first) => update({ mix: { ...x.mix, ...patch } }, first)} />
          {item.kind === 'part' && <Playing feel={{ ...STRAIGHT, ...feel }} onChange={(patch, first) => update({ feel: { ...feel, ...patch } }, first)} />}
          {changed && !voice && <button className="link strip-reset" onClick={() => update({ mix: x.mix?.pan ? { pan: x.mix.pan } : undefined, feel: undefined })}>Plain: no effects, straight from the grid</button>}
        </div>
      )}
    </div>
  )
}

function Presets({ lane, current, changed, onMix }: { lane: Lane; current?: VocalPreset; changed: boolean; onMix: (m: Partial<ChannelMix> | undefined) => void }) {
  const { takes } = useStudio()
  const use = async (p: VocalPreset) => {
    await takes.ready()
    const pieces = lane.clips.flatMap((c) => {
      const b = takes.buffers.get(c.take)
      if (!b) return []
      const at = (s: number) => Math.min(b.length, Math.round(s * b.sampleRate))
      return [{ samples: b.getChannelData(0).subarray(at(c.offset), at(c.offset + c.length)), sampleRate: b.sampleRate }]
    })
    onMix({ ...(lane.mix?.pan ? { pan: lane.mix.pan } : {}), ...p.mix, ...fitVoice(pieces) })
  }
  return (
    <div className="strip-presets">
      <div className="styles" role="group" aria-label="Voice sound">
        <button className={`chip${changed ? '' : ' on'}`} aria-pressed={!changed} onClick={() => onMix(lane.mix?.pan ? { pan: lane.mix.pan } : undefined)}>As recorded</button>
        {VOCAL_PRESETS.map((p) => <button key={p.id} className={`chip${current?.id === p.id ? ' on' : ''}`} aria-pressed={current?.id === p.id} onClick={() => void use(p)}>{p.name}</button>)}
      </div>
      <p>{current ? current.text : changed ? 'Your own settings.' : 'Pick a sound for your voice. Riff sets the level and the noise gate to suit your recording.'}</p>
    </div>
  )
}

function Sound({ mix, plain, bpm, audio, onChange }: { mix: ChannelMix; plain: ChannelMix; bpm: number; audio: boolean; onChange: (patch: Partial<ChannelMix>, first: boolean) => void }) {
  const knob = (key: keyof ChannelMix, label: string, hint: string, min: number, max: number, step: number, show: (v: number) => string) => (
    <Slider key={key} label={label} hint={hint} value={mix[key]} min={min} max={max} step={step} show={show} normal={plain[key]} onChange={(v, first) => onChange({ [key]: v }, first)} />
  )
  // Off sits at the open end of the high cut, where a filter does nothing anyway.
  const top = mix.highCut || 20000
  return (
    <div className="strip-knobs">
      <fieldset>
        <legend>Tone</legend>
        {knob('low', 'Low', 'Warmth and weight.', -15, 15, 0.5, signed)}
        {knob('mid', 'Mid', 'Body, and how clearly words come through.', -15, 15, 0.5, signed)}
        {knob('high', 'High', 'Air and brightness.', -15, 15, 0.5, signed)}
        {knob('lowCut', 'Low cut', 'Takes out rumble and thumps below this.', 0, 400, 5, (v) => (v < 15 ? 'off' : hertz(v)))}
        <Slider
          label="High cut" hint="Takes out everything above this, for a duller or older sound." value={Math.log2(top)} min={Math.log2(1000)} max={Math.log2(20000)} step={0.02} normal={Math.log2(20000)}
          show={(v) => (v > 14.27 ? 'off' : hertz(2 ** v))} onChange={(v, first) => onChange({ highCut: v > 14.27 ? 0 : Math.round(2 ** v) }, first)}
        />
      </fieldset>
      <fieldset>
        <legend>Dynamics</legend>
        {knob('gain', 'Boost', audio ? 'Louder or quieter before anything else. For takes that came out too soft.' : 'Louder or quieter before anything else.', -12, 24, 0.5, signed)}
        {audio && knob('gate', 'Noise gate', 'Turns the room down while nobody sings. Too much cuts off quiet words.', 0, 1, 0.01, share)}
        {knob('comp', 'Compression', 'Brings loud and quiet closer together.', 0, 1, 0.01, share)}
        {audio && knob('deess', 'De-esser', 'Softens sharp S and T sounds.', 0, 1, 0.01, share)}
      </fieldset>
      <fieldset>
        <legend>Space</legend>
        {knob('reverb', 'Reverb', 'Puts it in a room. More sounds further away.', 0, 1, 0.01, share)}
        {knob('delay', 'Echo', `Repeats in time with the song, every ${(45 / bpm).toFixed(2)} seconds.`, 0, 1, 0.01, share)}
        {knob('width', 'Width', 'Spreads it to both sides with a slow chorus.', 0, 1, 0.01, share)}
      </fieldset>
      <fieldset>
        <legend>Color</legend>
        {knob('drive', 'Grit', 'Warm at first, then dirty.', 0, 1, 0.01, share)}
        {knob('tape', 'Old tape', 'Pitch that drifts a little and a duller top.', 0, 1, 0.01, share)}
        {knob('duck', 'Duck under the kick', 'Steps back each time the kick hits, so both come through.', 0, 1, 0.01, share)}
      </fieldset>
    </div>
  )
}

/** How the part is played. The notes themselves stay where they are. */
function Playing({ feel, onChange }: { feel: Feel; onChange: (patch: Partial<Feel>, first: boolean) => void }) {
  const knob = (key: keyof Feel, label: string, hint: string, min: number, show: (v: number) => string) => (
    <Slider label={label} hint={hint} value={feel[key]} min={min} max={1} step={0.01} show={show} normal={0} onChange={(v, first) => onChange({ [key]: v }, first)} />
  )
  return (
    <fieldset className="strip-playing">
      <legend>Playing</legend>
      {knob('loose', 'Looseness', 'Small differences in timing and touch, like a real player.', 0, (v) => (v < 0.01 ? 'tight' : share(v)))}
      {knob('late', 'Timing', 'Ahead sounds eager, behind sounds laid back.', -1, (v) => (Math.abs(v) < 0.03 ? 'on the beat' : `${Math.round(Math.abs(v) * 28)} ms ${v < 0 ? 'ahead' : 'behind'}`))}
      {knob('force', 'Touch', 'How hard it is played.', -1, (v) => leaning(v, 'softer', 'harder'))}
    </fieldset>
  )
}
