import { flatten, stepSeconds, layout, type Clip, type Project } from '@shared/project'
import { played } from '@shared/feel'
import { isDrumKit } from '@shared/instruments'
import type { Note } from '@shared/song'

// Decides what sounds when. It only knows steps and seconds; whoever owns it
// (live playback or an export) turns its calls into sound. Reading the song
// afresh as it goes is what makes edits audible while it plays.

export interface SequencerOut {
  note(part: string, note: Note, time: number): void
  /** Play `length` seconds of a clip's take from `offset`, at `time`. */
  clip(lane: string, clip: Clip, time: number, offset: number, length: number): void
  /** A kick drum hits. It counts even when only another part is being listened to, so that part sounds as it does in the song. */
  kick?(time: number): void
  /** Every step, for the metronome. */
  step?(step: number, time: number): void
  /** The song ran out (it wasn't looping). */
  end?(time: number): void
}

export type Range = [from: number, to: number]

const push = <T>(map: Map<number, T[]>, key: number, value: T) => {
  const at = map.get(key)
  if (at) at.push(value)
  else map.set(key, [value])
}

export class Sequencer {
  running = false
  /** Play this range (steps) round and round. */
  loop: Range | null = null
  private total = 0
  private stepSec = 0.15
  private swing = 0
  private notes = new Map<number, { part: string; note: Note; shift: number }[]>()
  private kicks = new Map<number, number[]>()
  private clips: { lane: string; clip: Clip }[] = []
  // Where the song was at known moments; it runs steadily after each one.
  private anchors: { time: number; step: number }[] = []
  /** First step not handed out yet. */
  private next = 0

  constructor(private out: SequencerOut) {}

  /** `whole` is the song this is a part of, when only some of it plays: its kick still moves the rest. */
  load(p: Project, whole = p) {
    const sec = stepSeconds(p.bpm)
    if (this.running && sec !== this.stepSec) this.anchors.push({ time: this.timeOf(this.next), step: this.next })
    this.stepSec = sec
    this.swing = p.swing
    this.total = layout(p).at(-1)?.to ?? 0
    this.notes.clear()
    for (const t of flatten(p).tracks) {
      for (const n of t.notes) for (const { note, shift } of played(n, t.id, t.feel, sec)) push(this.notes, n.start, { part: t.id, note, shift })
    }
    this.kicks.clear()
    for (const t of whole.bandMuted ? [] : flatten(whole).tracks) {
      if (t.muted || !isDrumKit(t.instrument)) continue
      for (const n of t.notes) if (n.pitch === 'kick') for (const { shift } of played(n, t.id, t.feel, sec)) push(this.kicks, n.start, shift)
    }
    this.clips = p.lanes.flatMap((l) => l.clips.map((clip) => ({ lane: l.id, clip })))
  }

  start(step: number, time: number, loop: Range | null = null) {
    this.loop = loop
    this.anchors = [{ time, step }]
    this.next = step
    this.running = true
    this.underway(step, time, step)
  }

  stop() {
    this.running = false
    this.anchors = []
  }

  /** Hand out everything that starts before `until` (seconds). */
  advance(until: number) {
    while (this.running) {
      const time = this.timeOf(this.next)
      if (time >= until) return
      if (this.next >= this.limit()) {
        if (!this.loop || this.limit() <= this.loop[0]) {
          this.running = false
          this.out.end?.(time)
          return
        }
        this.next = this.loop[0]
        this.anchors = [...this.anchors.slice(-6), { time, step: this.next }]
        this.underway(this.next, time, this.next)
        continue
      }
      const step = this.next
      // Swing pushes every second 16th late.
      const late = step % 2 ? ((this.stepSec * 2) / 3) * this.swing : 0
      for (const shift of this.kicks.get(step) ?? []) this.out.kick?.(Math.max(0, time + late + shift))
      for (const { part, note, shift } of this.notes.get(step) ?? []) this.out.note(part, note, Math.max(0, time + late + shift))
      for (const { lane, clip } of this.clips) {
        if (clip.start >= step && clip.start < step + 1) this.emit(lane, clip, clip.start, time + (clip.start - step) * this.stepSec)
      }
      this.out.step?.(step, time)
      this.next = step + 1
    }
  }

  /** Hand out a lane's audio again from `time` on, after its clips or the loop changed. */
  refresh(lane: string, time: number) {
    if (!this.running) return
    // The song may not have started yet, or a jump back to the start of the loop may already be lined up.
    this.anchors.forEach((a, i) => {
      const jump = this.anchors[i + 1]?.time
      if (jump !== undefined && jump <= time) return
      const from = Math.max(time, a.time)
      const step = a.step + (from - a.time) / this.stepSec
      this.underway(step, from, jump === undefined ? Math.max(step, this.next) : a.step + (jump - a.time) / this.stepSec, lane, jump)
    })
  }

  /** Where the song is at a moment in audio time, in steps; -1 when stopped or before it starts. */
  position(time: number): number {
    let a: { time: number; step: number } | undefined
    for (const x of this.anchors) if (x.time <= time) a = x
    return a ? a.step + (time - a.time) / this.stepSec : -1
  }

  /** The same, but counting up to the start (below it) before the song begins; null when stopped. */
  approach(time: number): number | null {
    const first = this.anchors[0]
    if (!this.running || !first) return null
    return time < first.time ? first.step + (time - first.time) / this.stepSec : this.position(time)
  }

  private limit() {
    return this.loop ? Math.min(this.loop[1], this.total) : this.total
  }

  private timeOf(step: number) {
    const a = this.anchors[this.anchors.length - 1]
    return a.time + (step - a.step) * this.stepSec
  }

  /** Clips that start before step `before` and still have something to play from `step` on. */
  private underway(step: number, time: number, before: number, lane?: string, until?: number) {
    for (const c of this.clips) {
      if (lane && c.lane !== lane) continue
      const from = Math.max(c.clip.start, step)
      if (c.clip.start >= before) continue
      if (c.clip.start + c.clip.length / this.stepSec <= from) continue
      this.emit(c.lane, c.clip, from, time + (from - step) * this.stepSec, until)
    }
  }

  private emit(lane: string, clip: Clip, from: number, time: number, until?: number) {
    const skipped = (from - clip.start) * this.stepSec
    let length = clip.length - skipped
    // A loop cuts audio at its end; the end of the song lets it ring out.
    if (until !== undefined) length = Math.min(length, until - time)
    else if (this.loop) length = Math.min(length, (this.limit() - from) * this.stepSec)
    if (length > 0.001) this.out.clip(lane, clip, time, clip.offset + skipped, length)
  }
}
