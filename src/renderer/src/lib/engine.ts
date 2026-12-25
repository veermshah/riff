import * as Tone from 'tone'
import type { Instrument, Note } from '@shared/song'
import type { Clip, Project } from '@shared/project'
import { stepSeconds } from '@shared/project'
import { LiveNotes } from '@shared/liveNotes'
import { Board } from './board'
import { playClip } from './audio'
import { Output } from './output'
import { loadInstrument } from './samples'
import { Sequencer, type Range } from './sequencer'
import { auditionPhrase, makeVoice, type Voice } from './voices'

export interface PlayOptions {
  /** Step to start from. */
  from?: number
  /** Play this range round and round. */
  loop?: Range | null
  /** Bars of clicks before the song starts. */
  countIn?: number
  /** Keep clicking on every beat. */
  metronome?: boolean
}

/** Plays the song live, and the instruments from the keyboard. */
export class Engine {
  private song: Project | null = null
  private board = new Board()
  private voices = new Map<string, { voice: Voice; instrument: Instrument }>()
  private solo: ReadonlySet<string> = new Set()
  private buffers = new Map<string, AudioBuffer>()
  private sources = new Map<string, Set<Tone.ToneBufferSource>>()
  private clicks = new Tone.Volume(-8)
  private clicker = new Tone.MembraneSynth({ pitchDecay: 0.008, octaves: 2, envelope: { attack: 0.001, decay: 0.08, sustain: 0 } })
  private metronome = false
  /** How loud the song is in your headphones, apart from the mix itself. */
  private monitor = new Tone.Gain(1)
  // Not read from Tone's global: an export swaps that for its own while it sets up.
  private context = Tone.getContext() as Tone.Context
  readonly output = new Output(this.context)
  private auditioner: { id: string; voice: Voice } | null = null
  private listeners = new Set<() => void>()
  /** What each lane last played, to spot changes made under a playing song. */
  private laneShape = new Map<string, string>()

  private seq = new Sequencer({
    note: (part, note, time) => {
      try {
        this.voices.get(part)?.voice.trigger(note, time, stepSeconds(this.song!.bpm))
      } catch (err) {
        console.warn('note skipped', note.pitch, err)
      }
    },
    kick: (time) => this.board.duck(time, 60 / this.song!.bpm),
    clip: (lane, clip, time, offset, length) => this.playClip(lane, clip, time, offset, length),
    step: (step, time) => {
      if (this.metronome && step % 4 === 0) this.click(step % 16 === 0, time)
    },
    // Let the last notes ring before saying it's over.
    end: (time) => setTimeout(() => { if (!this.seq.running) this.stop() }, Math.max(0, (time - this.context.immediate()) * 1000))
  })

  constructor() {
    this.board.master.chain(this.monitor, this.output.song)
    this.clicker.chain(this.clicks, this.output.direct)
    this.context.on('tick', this.tick)
  }

  private tick = () => {
    if (this.seq.running) this.seq.advance(this.context.immediate() + this.context.lookAhead + this.context.updateInterval)
  }

  // -- The song ---------------------------------------------------------------

  setProject(song: Project) {
    this.song = song
    for (const [id, v] of this.voices) {
      if (song.parts.find((t) => t.id === id)?.instrument !== v.instrument) {
        v.voice.dispose()
        this.voices.delete(id)
        this.live.forgetTrack(id)
      }
    }
    this.board.sync(song, this.solo)
    for (const part of song.parts) {
      if (!this.voices.has(part.id)) {
        this.voices.set(part.id, { voice: makeVoice(part.instrument, this.board.channel(part.id).input), instrument: part.instrument })
      }
    }
    this.seq.load(song)
    const shapes = new Map(song.lanes.map((l) => [l.id, l.clips.map((c) => `${c.take},${c.start},${c.offset},${c.length}`).join(';')]))
    const changed = song.lanes.filter((l) => this.laneShape.get(l.id) !== shapes.get(l.id)).map((l) => l.id)
    for (const id of this.laneShape.keys()) if (!shapes.has(id)) this.stopLane(id)
    this.laneShape = shapes
    this.refreshLanes(changed)
  }

  setSolo(ids: ReadonlySet<string>) {
    this.solo = ids
    if (this.song) this.board.sync(this.song, ids)
  }

  /** Give the engine the audio of a take (null removes it). */
  setAudio(take: string, audio: AudioBuffer | null) {
    if (audio) this.buffers.set(take, audio)
    else this.buffers.delete(take)
    this.refreshLanes((this.song?.lanes ?? []).filter((l) => l.clips.some((c) => c.take === take)).map((l) => l.id))
  }

  level = (id: string) => (this.board.has(id) ? this.board.channel(id).level() : 0)

  // -- Transport --------------------------------------------------------------

  /** The limiter looks a little ahead, so everything is heard that much late. */
  get delay() {
    return this.output.delay
  }

  get sampleRate() {
    return this.context.sampleRate
  }

  get playing() {
    return this.seq.running
  }

  /** Called whenever playback starts, stops or runs out. */
  onChange(cb: () => void): () => void {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  /** Start playing; resolves to the exact moment (audio clock, seconds) the song itself begins. */
  async play({ from = 0, loop = null, countIn = 0, metronome = false }: PlayOptions = {}): Promise<number> {
    await Tone.start()
    this.silence()
    const beat = 60 / (this.song?.bpm ?? 120)
    const t0 = this.context.immediate() + (countIn ? 0.2 : 0.06)
    for (let i = 0; i < countIn * 4; i++) this.click(i % 4 === 0, t0 + i * beat)
    const start = t0 + countIn * 4 * beat
    this.metronome = metronome
    this.seq.start(from, start, loop)
    this.tick()
    this.changed()
    return start
  }

  /** Jump while playing. */
  seek(step: number) {
    if (!this.seq.running) return
    this.silence()
    this.seq.start(step, this.context.immediate() + 0.05, this.seq.loop)
    this.tick()
  }

  setLoop(loop: Range | null) {
    const was = this.seq.loop
    if (was?.[0] === loop?.[0] && was?.[1] === loop?.[1]) return
    this.seq.loop = loop
    // Audio that is playing was cut to fit the old loop, or would run past the end of the new one.
    this.refreshLanes((this.song?.lanes ?? []).map((l) => l.id))
  }

  stop() {
    this.stopReference()
    this.silence()
    this.metronome = false
    this.changed()
  }

  /** Current position in (fractional) steps as heard now, or -1 when stopped or still counting in. */
  position = (): number => this.seq.position(this.context.immediate())

  /** Like position, but running up to the start during a count-in; null when stopped. */
  approach = (): number | null => this.seq.approach(this.context.immediate())

  /** The clicks' own volume, 0..1. */
  setClickVolume(v: number) {
    this.clicks.volume.value = v <= 0 ? -Infinity : 20 * Math.log10(v) - 2
  }

  /** Headphone level of the music while recording, 0..1. The mix stays as it is. */
  setMusicVolume(v: number) {
    this.monitor.gain.rampTo(v, 0.03)
  }

  private reference: { src: Tone.ToneBufferSource; level: Tone.Gain } | null = null

  /** Hear another recording in place of the song, which keeps running silently so switching back is instant. */
  playReference(buffer: AudioBuffer, from: number, level: number) {
    this.stopReference()
    const gain = new Tone.Gain(level).connect(this.output.direct)
    const src = new Tone.ToneBufferSource({ url: buffer, loop: true, fadeIn: 0.02, fadeOut: 0.02 }).connect(gain)
    src.start(this.context.immediate() + 0.02, from)
    this.reference = { src, level: gain }
    this.output.songLevel(0)
  }

  /** Back to the song, at this level (linear). */
  stopReference(song = 1) {
    this.output.songLevel(song)
    if (!this.reference) return
    const { src, level } = this.reference
    this.reference = null
    src.onended = () => level.dispose()
    src.stop(this.context.immediate())
  }

  private silence() {
    this.seq.stop()
    for (const lane of this.sources.keys()) this.stopLane(lane)
    for (const { voice } of this.voices.values()) voice.hush()
    this.board.unduck()
  }

  private changed() {
    for (const cb of this.listeners) cb()
    if (this.seq.running) this.frame()
  }

  private frames = new Set<() => void>()
  private frameId = 0
  private frame = () => {
    cancelAnimationFrame(this.frameId)
    // One last call after stopping, so playheads put themselves away.
    if (this.seq.running) this.frameId = requestAnimationFrame(this.frame)
    for (const cb of this.frames) cb()
  }

  /** Called on every screen refresh while the song plays, and once when it stops. */
  onFrame(cb: () => void): () => void {
    this.frames.add(cb)
    return () => this.frames.delete(cb)
  }

  private click(accent: boolean, time: number) {
    this.clicker.triggerAttackRelease(accent ? 'C5' : 'G4', '32n', time)
  }

  // -- Audio lanes ------------------------------------------------------------

  private playClip(lane: string, clip: Clip, time: number, offset: number, length: number) {
    const buffer = this.buffers.get(clip.take)
    if (!buffer || !this.board.has(lane)) return
    const src = playClip(buffer, clip, this.board.channel(lane).input, time, offset, length)
    if (!src) return
    let mine = this.sources.get(lane)
    if (!mine) this.sources.set(lane, (mine = new Set()))
    mine.add(src)
    src.onended = () => {
      mine.delete(src)
      src.dispose()
    }
  }

  private stopLane(lane: string, time?: number) {
    for (const src of this.sources.get(lane) ?? []) {
      try {
        src.stop(time)
      } catch {
        /* already stopped */
      }
    }
  }

  /** Swap in changed clips or audio without stopping the song. */
  private refreshLanes(ids: string[]) {
    if (!this.seq.running || !ids.length) return
    const at = this.context.immediate() + 0.04
    for (const id of ids) {
      this.stopLane(id, at)
      this.seq.refresh(id, at)
    }
  }

  // -- Playing by hand --------------------------------------------------------

  // Counts how many keys hold each pitch so the synth gets one attack and one
  // release per pitch even when chords share notes.
  private live = new LiveNotes({
    attack: (part, pitch, velocity) => this.voices.get(part)?.voice.attack(pitch, velocity),
    release: (part, pitch) => this.voices.get(part)?.voice.release(pitch)
  })

  async noteOn(part: string, pitch: string, velocity = 0.8) {
    this.live.press(part, pitch)
    // The browser keeps audio suspended until the first key or click; wait for
    // it. `start` skips the note if the key was already let go meanwhile.
    if (this.context.state !== 'running') await Tone.start()
    this.live.start(part, pitch, velocity)
  }

  noteOff(part: string, pitch: string) {
    this.live.release(part, pitch)
  }

  /** Panic: stop every live-played note on every instrument. */
  allNotesOff() {
    this.live.releaseAll()
  }

  /**
   * Start audio from inside a click or key press. Browsers only allow it in
   * response to one, and resuming can take a moment, so doing it on the first
   * interaction means the first notes played aren't lost.
   */
  unlock() {
    if (this.context.state !== 'running') void Tone.start().catch(() => {})
  }

  /**
   * Play a short phrase on an instrument so it can be heard before (or right
   * after) picking it. Waits for its samples to load first.
   */
  async audition(id: Instrument) {
    await Tone.start()
    await loadInstrument(id).catch(() => {})
    if (this.auditioner?.id !== id) {
      const old = this.auditioner
      if (old) setTimeout(() => { old.voice.dispose(); this.board.drop(`~${old.id}`) }, 4000)
      this.auditioner = { id, voice: makeVoice(id, this.board.scratch(id).input) }
    }
    const { voice } = this.auditioner
    const step = stepSeconds(Math.max(90, this.song?.bpm ?? 110))
    const t0 = this.context.now() + 0.05
    for (const n of auditionPhrase(id)) voice.trigger(n, t0 + n.start * step, step)
  }

  /** Audition a single note (e.g. when clicking the piano roll). */
  async preview(part: string, note: Note) {
    await Tone.start()
    this.voices.get(part)?.voice.trigger(note, this.context.immediate() + 0.01, stepSeconds(this.song?.bpm ?? 120))
  }

  dispose() {
    this.allNotesOff()
    this.stop()
    cancelAnimationFrame(this.frameId)
    this.frames.clear()
    this.listeners.clear()
    this.context.off('tick', this.tick)
    for (const v of this.voices.values()) v.voice.dispose()
    this.voices.clear()
    this.auditioner?.voice.dispose()
    this.board.dispose()
    this.monitor.dispose()
    this.output.dispose()
    this.clicker.dispose()
    this.clicks.dispose()
  }
}
