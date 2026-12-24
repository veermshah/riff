import * as Tone from 'tone'
import { stepSeconds, totalSteps, type Project } from '@shared/project'
import { Board, audible } from './board'
import { fromBuffer, playClip, type StoredAudio } from './audio'
import { loadInstrument, needsSamples } from './samples'
import { Sequencer } from './sequencer'
import { makeVoice } from './voices'

export interface RenderOptions {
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

/**
 * Render the arrangement faster than real time through the same instruments
 * and mixing desk as live playback. Solo is ignored, so an export is always
 * the full mix. The result can go above full scale; mastering takes care of that.
 */
export async function renderProject(song: Project, audio: ReadonlyMap<string, AudioBuffer>, opts: RenderOptions = {}): Promise<StoredAudio> {
  const only = new Set(opts.only)
  const parts = song.parts.filter((x) => audible(song, x, only) && song.sections.some((s) => s.notes[x.id]?.length))
  const lanes = song.lanes.filter((x) => audible(song, x, only) && x.clips.length)
  // Recorded instruments must be in memory before the render starts.
  await Promise.all(parts.filter((t) => needsSamples(t.instrument)).map((t) => loadInstrument(t.instrument)))
  const [from, to] = opts.range ?? [0, totalSteps(song)]
  const stepSec = stepSeconds(song.bpm)
  const seconds = Math.max(0.1, (to - from) * stepSec + (opts.tail ?? 3))
  const dryMix = <T extends { mix?: object }>(x: T): T => (opts.dry ? { ...x, mix: { ...x.mix, reverb: 0, delay: 0 } } : x)
  const mixed: Project = { ...song, parts: parts.map(dryMix), lanes: lanes.map(dryMix) }

  const ctx = new Tone.OfflineContext(2, seconds, opts.sampleRate ?? 44100)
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
      try { voices.get(part)?.trigger(note, time, stepSec) } catch (err) { console.warn('note skipped', note.pitch, err) }
    },
    clip: (lane, clip, time, offset, length) => {
      const buffer = audio.get(clip.take)
      if (buffer) playClip(buffer, clip, board.channel(lane).input, time, offset, length)
    }
  })
  seq.load(mixed)
  // Audio stops at the end of a chosen range, but rings out at the end of the song.
  seq.start(from, 0, to < totalSteps(song) ? [from, to] : null)
  const end = (to - from) * stepSec - 1e-6
  ctx.on('tick', () => seq.advance(Math.min(ctx.currentTime + 0.05, end)))
  const rendered = await ctx.render()
  const buf = rendered.get()
  if (!buf) throw new Error('Nothing was rendered')
  return fromBuffer(buf)
}
