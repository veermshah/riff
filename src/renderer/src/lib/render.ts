import * as Tone from 'tone'
import { random } from '@shared/codecs/pcm'
import { stepSeconds, totalSteps, type Project } from '@shared/project'
import type { Note } from '@shared/song'
import { audioJob, cancelled, type Control } from './audioJobs'
import { Board, audible } from './board'
import { fromBuffer, playClip, toBuffer, type StoredAudio } from './audio'
import { canPause, RenderContext } from './renderContext'
import { loadInstrument, needsSamples } from './samples'
import { Sequencer } from './sequencer'
import { makeVoice } from './voices'

export interface RenderOptions extends Control {
  /** Only these instruments or lanes (for stems); everything that isn't muted otherwise. */
  only?: string[]
  /** Steps; the whole song otherwise. */
  range?: [from: number, to: number]
  sampleRate?: number
  /** Extra seconds for the last notes and reverb to die away. */
  tail?: number
  /** Leave out reverb and delay. */
  dry?: boolean
}

export const FILE_RATE = 44100

/**
 * Render the arrangement faster than real time through the same instruments
 * and mixing desk as live playback. Solo is ignored, so an export is always
 * the full mix. The result can go above full scale; mastering takes care of that.
 */
export async function renderProject(song: Project, audio: ReadonlyMap<string, AudioBuffer>, opts: RenderOptions = {}): Promise<StoredAudio> {
  const mix = await renderMix(song, audio, opts)
  const to = opts.sampleRate ?? FILE_RATE
  if (mix.sampleRate === to) return mix
  return { sampleRate: to, channels: await audioJob('resample', { channels: mix.channels, from: mix.sampleRate, to }, true, { signal: opts.signal }) }
}

/** The instruments and lanes that will be heard. */
export function heardIn(song: Project, only: ReadonlySet<string> = new Set()) {
  return {
    parts: song.parts.filter((x) => audible(song, x, only) && song.sections.some((s) => s.notes[x.id]?.length)),
    lanes: song.lanes.filter((x) => audible(song, x, only) && x.clips.length)
  }
}

/** The mix at the sample rate you hear it at, so every filter behaves exactly as it does live. */
export async function renderMix(song: Project, audio: ReadonlyMap<string, AudioBuffer>, opts: RenderOptions = {}): Promise<StoredAudio> {
  const only = new Set(opts.only)
  const { parts, lanes } = heardIn(song, only)
  const live = Tone.getContext().sampleRate
  const rate = live === 44100 ? live : 48000
  // Recorded instruments must be in memory before the render starts.
  await Promise.all(parts.filter((t) => needsSamples(t.instrument)).map((t) => loadInstrument(t.instrument)))
  const takes = new Map<string, AudioBuffer>()
  for (const id of new Set(lanes.flatMap((l) => l.clips.map((c) => c.take)))) {
    const buffer = audio.get(id)
    if (buffer) takes.set(id, await atRate(buffer, rate, opts))
  }
  if (opts.signal?.aborted) throw cancelled()
  const [from, to] = opts.range ?? [0, totalSteps(song)]
  const stepSec = stepSeconds(song.bpm)
  const seconds = Math.max(0.1, (to - from) * stepSec + (opts.tail ?? 3))
  const dryMix = <T extends { mix?: object }>(x: T): T => (opts.dry ? { ...x, mix: { ...x.mix, reverb: 0, delay: 0 } } : x)
  const mixed: Project = { ...song, parts: parts.map(dryMix), lanes: lanes.map(dryMix) }

  const ctx = canPause() ? new RenderContext(seconds, rate) : new Tone.OfflineContext(2, seconds, rate)
  // Tone builds nodes on its global context. Borrow that only for moments, so
  // the song can keep playing live while an export is prepared.
  const build = <T>(fn: () => T): T => {
    const live = Tone.getContext()
    Tone.setContext(ctx)
    try { return fn() } finally { Tone.setContext(live) }
  }
  const board = build(() => {
    const b = new Board()
    b.master.toDestination()
    b.sync(mixed, only, 0)
    return b
  })
  await board.ready()
  const voices = build(() => new Map(mixed.parts.map((x) => [x.id, makeVoice(x.instrument, board.channel(x.id).input)])))
  const seq = new Sequencer({
    note: (part, note, time) => {
      try { repeatable(part, note, time, () => voices.get(part)?.trigger(note, time, stepSec)) } catch (err) { console.warn('note skipped', note.pitch, err) }
    },
    clip: (lane, clip, time, offset, length) => {
      const buffer = takes.get(clip.take)
      if (buffer) playClip(buffer, clip, board.channel(lane).input, time, offset, length)
    }
  })
  seq.load(mixed)
  // Audio stops at the end of a chosen range, but rings out at the end of the song.
  seq.start(from, 0, to < totalSteps(song) ? [from, to] : null)
  const end = (to - from) * stepSec - 1e-6
  ctx.on('tick', () => seq.advance(Math.min(ctx.now() + 0.11, end)))
  try {
    return fromBuffer(ctx instanceof RenderContext ? await ctx.run(opts) : (await ctx.render()).get()!)
  } finally {
    seq.stop()
    for (const v of voices.values()) v.dispose()
    board.dispose()
    ctx.dispose()
  }
}

/**
 * Noise in the drum synths starts at a random point. Fixing that point for
 * each note makes every export the same, and stems add up to the mix.
 */
function repeatable(part: string, note: Note, time: number, play: () => void) {
  let seed = Math.round(time * 1000)
  for (const c of `${part}${note.pitch}`) seed = Math.imul(seed ^ c.charCodeAt(0), 16777619)
  const usual = Math.random
  Math.random = random(seed)
  try { play() } finally { Math.random = usual }
}

const converted = new WeakMap<AudioBuffer, Map<number, Promise<AudioBuffer>>>()

/** A take at another sample rate, properly converted and remembered. */
function atRate(buffer: AudioBuffer, rate: number, control: Control): Promise<AudioBuffer> {
  if (buffer.sampleRate === rate) return Promise.resolve(buffer)
  let mine = converted.get(buffer)
  if (!mine) converted.set(buffer, (mine = new Map()))
  let p = mine.get(rate)
  if (!p) {
    const { channels } = fromBuffer(buffer)
    p = audioJob('resample', { channels, from: buffer.sampleRate, to: rate }, true, { signal: control.signal }).then((out) => toBuffer({ sampleRate: rate, channels: out }))
    p.catch(() => mine.delete(rate))
    mine.set(rate, p)
  }
  return p
}
