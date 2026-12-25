import * as Tone from 'tone'
import { DRUM_SOUNDS, midiToPitch, pitchToMidi, type DrumSound, type Instrument, type Note } from '@shared/song'
import { MonoStack } from '@shared/liveNotes'
import { hitFile, instrumentDef, layerFile, sampleGainDb, strengthOf, type HitsDef, type KitDef, type LayeredDef, type SampledDef } from '@shared/instruments'
import { primeNoise } from './repeatable'
import { loadInstrument, loadedSamples, type FileSet, type KitSet, type SampleSet } from './samples'

// The instruments: synths, recorded instruments and drum kits behind one interface.

export interface Voice {
  trigger(note: Note, time: number, stepSeconds: number): void
  /** Live play from the computer keyboard: hold until release. */
  attack(pitch: string, velocity: number): void
  release(pitch: string): void
  /** Let go of everything that is sounding. */
  hush(): void
  dispose(): void
}

// A key tapped and let go in the same instant (fast taps, key remappers that
// only send a key on release) would otherwise start and stop the envelope at
// the same moment and make no sound. Live notes last at least this long.
const MIN_LIVE_GATE = 0.09

function drumKit(out: Tone.ToneAudioNode): { trigger: Voice['trigger']; dispose(): void } {
  primeNoise()
  const kick = new Tone.MembraneSynth({ pitchDecay: 0.05, octaves: 6, envelope: { attack: 0.001, decay: 0.4, sustain: 0, release: 0.2 } }).connect(out)
  const tom = new Tone.MembraneSynth({ pitchDecay: 0.08, octaves: 3, envelope: { attack: 0.001, decay: 0.3, sustain: 0, release: 0.2 } }).connect(out)
  const snareFilter = new Tone.Filter(1800, 'bandpass').connect(out)
  const snare = new Tone.NoiseSynth({ noise: { type: 'white' }, envelope: { attack: 0.001, decay: 0.18, sustain: 0 } }).connect(snareFilter)
  const snareBody = new Tone.MembraneSynth({ pitchDecay: 0.02, octaves: 2, envelope: { attack: 0.001, decay: 0.12, sustain: 0 } }).connect(out)
  const clapFilter = new Tone.Filter(1200, 'bandpass').connect(out)
  const clap = new Tone.NoiseSynth({ noise: { type: 'pink' }, envelope: { attack: 0.003, decay: 0.22, sustain: 0 } }).connect(clapFilter)
  const hatFilter = new Tone.Filter(7000, 'highpass').connect(out)
  const hat = new Tone.NoiseSynth({ noise: { type: 'white' }, envelope: { attack: 0.001, decay: 0.05, sustain: 0 } }).connect(hatFilter)
  const openhat = new Tone.NoiseSynth({ noise: { type: 'white' }, envelope: { attack: 0.001, decay: 0.35, sustain: 0 } }).connect(hatFilter)
  const rim = new Tone.MembraneSynth({ pitchDecay: 0.005, octaves: 1, envelope: { attack: 0.001, decay: 0.04, sustain: 0 } }).connect(out)
  const crashFilter = new Tone.Filter(5000, 'highpass').connect(out)
  const crash = new Tone.NoiseSynth({ noise: { type: 'white' }, envelope: { attack: 0.002, decay: 1.6, sustain: 0 } }).connect(crashFilter)
  const ride = new Tone.MetalSynth({ envelope: { attack: 0.001, decay: 1.2, release: 0.3 }, harmonicity: 5.1, modulationIndex: 20, resonance: 5000, octaves: 1 }).connect(out)
  ride.frequency.value = 300
  ride.volume.value = -16
  const bellFilter = new Tone.Filter(900, 'bandpass').connect(out)
  const bell = new Tone.PolySynth(Tone.Synth, { oscillator: { type: 'square' }, envelope: { attack: 0.001, decay: 0.25, sustain: 0, release: 0.05 } }).connect(bellFilter)
  bell.volume.value = -6

  const play: Record<DrumSound, (t: number, v: number) => void> = {
    kick: (t, v) => kick.triggerAttackRelease('C1', '8n', t, v),
    tom: (t, v) => tom.triggerAttackRelease('G2', '8n', t, v),
    snare: (t, v) => {
      snare.triggerAttackRelease('16n', t, v * 0.8)
      snareBody.triggerAttackRelease('A2', '32n', t, v * 0.6)
    },
    clap: (t, v) => clap.triggerAttackRelease('16n', t, v),
    hat: (t, v) => hat.triggerAttackRelease('32n', t, v * 0.5),
    openhat: (t, v) => openhat.triggerAttackRelease('8n', t, v * 0.45),
    rim: (t, v) => rim.triggerAttackRelease('E5', '32n', t, v * 0.7),
    crash: (t, v) => crash.triggerAttackRelease('2n', t, v * 0.4),
    ride: (t, v) => ride.triggerAttackRelease('8n', t, v * 0.6),
    cowbell: (t, v) => bell.triggerAttackRelease([540, 800], '16n', t, v * 0.5)
  }
  const nodes = [kick, tom, snare, snareBody, snareFilter, clap, clapFilter, hat, openhat, hatFilter, rim, crash, crashFilter, ride, bell, bellFilter]
  return {
    trigger: (note, time) => play[note.pitch as DrumSound]?.(time, note.velocity),
    dispose: () => nodes.forEach((n) => n.dispose())
  }
}

// How loud each drum sound sits in a sampled kit (the files are all peak-normalised).
const KIT_MIX: Record<DrumSound, number> = {
  kick: 1, snare: 0.85, clap: 0.8, hat: 0.45, openhat: 0.4, tom: 0.75, rim: 0.6, crash: 0.5, ride: 0.4, cowbell: 0.5
}

/** A drum kit that plays recorded hits. Silent until its samples arrive. */
function sampledKit(def: KitDef, out: Tone.ToneAudioNode): { trigger: Voice['trigger']; dispose(): void } {
  let open: Tone.ToneBufferSource | null = null
  const live = new Set<Tone.ToneBufferSource>()
  // The synth kit stands in until the recordings arrive.
  let stand: ReturnType<typeof drumKit> | null = loadedSamples(def.id) ? null : drumKit(out)
  void loadInstrument(def.id).catch(() => {})
  return {
    trigger: (note, time, stepSeconds) => {
      const sound = note.pitch as DrumSound
      const buffer = (loadedSamples(def.id) as KitSet | undefined)?.[sound]
      if (!buffer) return stand?.trigger(note, time, stepSeconds)
      // A closed hat cuts off a ringing open hat, like a real one.
      if ((sound === 'hat' || sound === 'openhat') && open) {
        try { open.stop(time) } catch { /* already ended */ }
        open = null
      }
      // Bound to the output's context: during an offline render, Tone's global
      // context is already back to the live one when these callbacks run.
      const src = new Tone.ToneBufferSource({ url: buffer, context: out.context }).connect(out)
      src.fadeOut = 0.02
      // A render that sets everything up beforehand must not lose sounds it has yet to make.
      src.onended = () => { live.delete(src); if (!out.context.isOffline) src.dispose() }
      live.add(src)
      src.start(time, 0, undefined, note.velocity * (KIT_MIX[sound] ?? 0.7))
      if (sound === 'openhat') open = src
    },
    dispose: () => {
      for (const src of live) src.dispose()
      live.clear()
      stand?.dispose()
      stand = null
    }
  }
}

/**
 * A recorded instrument. Until its samples have loaded it plays a plain synth
 * so nothing goes silent, then switches over.
 */
function sampledInstrument(def: SampledDef, out: Tone.ToneAudioNode) {
  const fallback = standIn(out, def.release)
  let sampler: Tone.Sampler | null = null
  let disposed = false
  const make = (set: SampleSet) => {
    if (disposed || sampler) return
    sampler = new Tone.Sampler({ urls: set, release: def.release, attack: 0 }).connect(out)
    sampler.volume.value = sampleGainDb(def.id) + 2
  }
  const now = loadedSamples(def.id) as SampleSet | undefined
  if (now) make(now)
  else void loadInstrument(def.id).then(() => make(loadedSamples(def.id) as SampleSet)).catch(() => {})
  // Which sound each held key started on, so its release goes to the same one.
  const heldOn = new Map<string, Tone.Sampler | Tone.PolySynth>()
  return {
    triggerAttackRelease: (pitch: string, duration: number, time: number, velocity: number) =>
      (sampler ?? fallback).triggerAttackRelease(pitch, duration, time, velocity),
    triggerAttack: (pitch: string, time: number, velocity: number) => {
      const s = sampler ?? fallback
      heldOn.set(pitch, s)
      s.triggerAttack(pitch, time, velocity)
    },
    triggerRelease: (pitch: string, time: number) => {
      const s = heldOn.get(pitch) ?? sampler ?? fallback
      heldOn.delete(pitch)
      s.triggerRelease(pitch, time)
    },
    releaseAll: () => {
      heldOn.clear()
      fallback.releaseAll()
      sampler?.releaseAll()
    },
    dispose: () => {
      disposed = true
      fallback.dispose()
      sampler?.dispose()
    }
  }
}

function melodic(instrument: Instrument, out: Tone.ToneAudioNode): Tone.PolySynth | Tone.MonoSynth {
  switch (instrument) {
    case 'bass':
      return new Tone.MonoSynth({
        oscillator: { type: 'sawtooth' },
        filter: { Q: 2, type: 'lowpass', rolloff: -24 },
        envelope: { attack: 0.005, decay: 0.2, sustain: 0.5, release: 0.15 },
        filterEnvelope: { attack: 0.005, decay: 0.15, sustain: 0.3, release: 0.2, baseFrequency: 120, octaves: 2.5 }
      }).connect(out)
    case 'lead':
      return new Tone.PolySynth(Tone.Synth, {
        oscillator: { type: 'fatsawtooth', count: 3, spread: 18 },
        envelope: { attack: 0.01, decay: 0.15, sustain: 0.6, release: 0.25 }
      }).connect(out)
    case 'pad':
      return new Tone.PolySynth(Tone.AMSynth, {
        envelope: { attack: 0.4, decay: 0.3, sustain: 0.8, release: 1.6 }
      }).connect(out)
    case 'pluck':
      return new Tone.PolySynth(Tone.Synth, {
        oscillator: { type: 'triangle' },
        envelope: { attack: 0.002, decay: 0.25, sustain: 0.05, release: 0.3 }
      }).connect(out)
    case 'keys':
    default:
      return new Tone.PolySynth(Tone.FMSynth, {
        harmonicity: 3,
        modulationIndex: 6,
        envelope: { attack: 0.005, decay: 0.6, sustain: 0.25, release: 0.8 }
      }).connect(out)
  }
}

// -- Studio instruments ------------------------------------------------------------
//
// These build every note from the browser's own audio nodes and throw it away
// when it has died out. That is lighter than a pool of synths kept ready, never
// drops a note when too many overlap (the oldest makes room), and the moment and
// pitch of everything are set in advance, so an export is the same every time.

type Ctx = Tone.BaseContext

/** One note while it sounds. */
interface Sounding {
  /** When it will be silent, in seconds; Infinity while it is held. */
  ends: number
  /** Let go at `time`; it rings out the way the instrument does. */
  release(time: number): void
  /** Silence it at `time`, for a note that needs its place. */
  cut(time: number): void
}

/** Seconds it takes to silence a note without a click. */
const CUT = 0.02

const hertz = (midi: number) => 440 * 2 ** ((midi - 69) / 12)

function gainNode(ctx: Ctx, value: number, to?: AudioNode): GainNode {
  const g = ctx.createGain()
  g.gain.value = value
  if (to) g.connect(to)
  return g
}

/**
 * A source of silence that never ends. Between notes a browser unhooks whatever
 * has nothing playing into it, at a moment that is up to chance, and cuts off
 * what is still ringing in the filters after it. This keeps it all hooked up.
 */
function keepAwake(ctx: Ctx, node: AudioNode): () => void {
  const silence = ctx.createConstantSource()
  silence.offset.value = 0
  silence.connect(node)
  silence.start()
  return () => {
    silence.stop()
    silence.disconnect()
  }
}

/** Everything a note plays goes through one gain, which lets it go (`fade` is the time constant) or cuts it off. */
function letGo(sources: AudioScheduledSourceNode[], door: GainNode, fade: number, ends = Infinity): Sounding {
  const end = (time: number) => {
    // All the way shut before the sources stop, for the same reason.
    door.gain.setValueAtTime(0, time)
    for (const s of sources) s.stop(time + 0.01)
    note.ends = time
  }
  const note: Sounding = {
    ends,
    release: (time) => {
      if (time >= note.ends) return
      door.gain.cancelScheduledValues(time)
      door.gain.setTargetAtTime(0, time, fade)
      // Eight time constants down it is 70 dB quieter.
      end(Math.min(note.ends, time + fade * 8))
    },
    cut: (time) => {
      if (time >= note.ends) return
      door.gain.cancelScheduledValues(time)
      door.gain.setTargetAtTime(0, time, CUT / 8)
      end(time + CUT)
    }
  }
  sources[0].onended = () => door.disconnect()
  if (ends < Infinity) end(ends)
  return note
}

/**
 * Where an instrument's notes are added together. A browser adds up three or
 * more sounds in no fixed order, and rounding makes each order come out a
 * little different, so an export would never be quite the same twice. Here each
 * note joins a line in a place of its own, where only two sounds ever meet.
 */
class Places {
  private places: { joint: GainNode; note: Sounding | null; since: number }[] = []

  constructor(private ctx: Ctx, to: AudioNode, size: number) {
    for (let i = 0; i < size; i++) this.places.push({ joint: gainNode(ctx, 1, this.places[i - 1]?.joint ?? to), note: null, since: 0 })
  }

  /** Start a note in a free place. When there is none, the oldest note gives up its own. */
  begin(time: number, strike: (to: AudioNode) => Sounding): Sounding {
    let place = this.places.find((p) => !p.note || p.note.ends <= time)
    if (!place) {
      place = this.places.reduce((a, b) => (b.since < a.since ? b : a))
      // Just before, so it is gone when the new one starts.
      place.note!.cut(Math.max(this.ctx.currentTime, time - CUT))
    }
    place.since = time
    return (place.note = strike(place.joint))
  }

  silence(time: number) {
    for (const p of this.places) {
      p.note?.cut(time)
      p.note = null
    }
  }
}

/** What a studio instrument needs to be played. */
interface Player {
  strike(midi: number, velocity: number, time: number, to: AudioNode): Sounding
  /** Where its notes go. */
  into: AudioNode
  /** How many may sound at once. */
  most: number
  dispose(): void
}

/** A Voice that strikes a player's notes and lets go of them. */
function playing({ strike, into, most, dispose }: Player, out: Tone.ToneAudioNode): Voice {
  const places = new Places(out.context, into, most)
  const rest = keepAwake(out.context, into)
  const held = new Map<string, { note: Sounding; since: number; velocity: number }>()
  const begin = (pitch: string, velocity: number, time: number): Sounding | null => {
    const midi = pitchToMidi(pitch)
    return midi === null ? null : places.begin(time, (to) => strike(midi, velocity, time, to))
  }
  const attack = (pitch: string, velocity: number) => {
    const since = soon(out)
    const note = begin(pitch, velocity, since)
    if (note) held.set(pitch, { note, since, velocity })
  }
  const hush = () => {
    places.silence(out.context.immediate())
    held.clear()
  }
  return {
    trigger: (note, time, stepSeconds) => begin(note.pitch, note.velocity, time)?.release(time + Math.max(0.03, note.length * stepSeconds * 0.95)),
    attack,
    release: (pitch) => {
      const h = held.get(pitch)
      if (!h) return
      held.delete(pitch)
      const under = [...held].at(-1)
      // With one voice, letting go of a key brings back the one still held beneath it.
      if (most === 1 && under && h.note.ends === Infinity) attack(under[0], under[1].velocity)
      else h.note.release(Math.max(soon(out), h.since + MIN_LIVE_GATE))
    },
    hush,
    dispose: () => {
      hush()
      rest()
      dispose()
    }
  }
}

/** Play a recording from `time` on; `speed` times as fast, which makes it that much higher. */
function playFile(ctx: Ctx, buffer: AudioBuffer, time: number, level: number, to: AudioNode, fade: number, speed = 1, loop?: readonly [number, number]): Sounding {
  const src = ctx.createBufferSource()
  src.buffer = buffer
  src.playbackRate.value = speed
  if (loop) {
    src.loop = true
    src.loopStart = loop[0]
    src.loopEnd = loop[1]
  }
  const door = gainNode(ctx, level, to)
  src.connect(door)
  src.start(time)
  return letGo([src], door, fade, loop ? Infinity : time + buffer.duration / speed)
}

/** Which of `n` takes comes next: never the same twice in a row. */
function takeTurns() {
  const last = new Map<string, number>()
  return (key: string, n: number): number => {
    const was = last.get(key)
    const take = n < 2 ? 0 : was === undefined ? Math.floor(Math.random() * n) : (was + 1 + Math.floor(Math.random() * (n - 1))) % n
    last.set(key, take)
    return take
  }
}

/** A plain synth to play until an instrument's recordings have arrived. */
const standIn = (out: Tone.ToneAudioNode, release: number) => {
  const synth = new Tone.PolySynth(Tone.Synth, {
    oscillator: { type: 'triangle' },
    envelope: { attack: 0.005, decay: 0.3, sustain: 0.4, release: Math.min(release, 0.8) }
  }).connect(out)
  synth.volume.value = -10
  return synth
}

/** An instrument recorded at several strengths. */
function layeredInstrument(def: LayeredDef, out: Tone.ToneAudioNode): Player {
  const ctx = out.context
  const level = gainNode(ctx, Tone.dbToGain(sampleGainDb(def.id) + 2))
  Tone.connect(level, out)
  const turn = takeTurns()
  const waiting = loadedSamples(def.id) ? null : standIn(out, def.release)
  void loadInstrument(def.id).catch(() => {})
  return {
    into: level,
    // Enough for both hands and what still rings: recordings are cheap to play.
    most: 24,
    strike: (midi, velocity, time, to) => {
      const files = loadedSamples(def.id) as FileSet | undefined
      if (!files) {
        const pitch = midiToPitch(midi)
        waiting?.triggerAttack(pitch, time, velocity)
        const over = (t: number) => {
          note.ends = t
          waiting?.triggerRelease(pitch, t)
        }
        const note: Sounding = { ends: Infinity, release: over, cut: over }
        return note
      }
      const from = def.notes.reduce((a, b) => (Math.abs(b - midi) < Math.abs(a - midi) ? b : a))
      const layer = strengthOf(velocity, def.layers)
      const file = files[layerFile(def, from, layer, turn(`${from}`, def.takes))]
      return playFile(ctx, file, time, velocity, to, def.release / 4, 2 ** ((midi - from) / 12), def.loop)
    },
    dispose: () => {
      waiting?.dispose()
      level.disconnect()
    }
  }
}

/** A drum kit recorded at several strengths, with takes that alternate. */
function hitsKit(def: HitsDef, out: Tone.ToneAudioNode): { trigger: Voice['trigger']; hush(): void; dispose(): void } {
  const ctx = out.context
  const bus = gainNode(ctx, 1)
  Tone.connect(bus, out)
  const turn = takeTurns()
  const waiting = loadedSamples(def.id) ? null : drumKit(out)
  void loadInstrument(def.id).catch(() => {})
  const places = new Places(ctx, bus, 16)
  const rest = keepAwake(ctx, bus)
  let open: Sounding | null = null
  return {
    trigger: (note, time, stepSeconds) => {
      const sound = note.pitch as DrumSound
      const files = loadedSamples(def.id) as FileSet | undefined
      if (!files) return waiting?.trigger(note, time, stepSeconds)
      const takes = def.hits[sound]
      if (!takes) return
      // A closed hat cuts off a ringing open hat, like a real one.
      if (sound === 'hat' || sound === 'openhat') open?.cut(time)
      const layer = strengthOf(note.velocity, takes.length)
      const file = files[hitFile(def, sound, layer, turn(sound, takes[layer]))]
      const hit = places.begin(time, (to) => playFile(ctx, file, time, note.velocity * KIT_MIX[sound], to, 0.02))
      if (sound === 'openhat') open = hit
    },
    hush: () => places.silence(ctx.immediate()),
    dispose: () => {
      places.silence(ctx.immediate())
      rest()
      waiting?.dispose()
      bus.disconnect()
    }
  }
}

/** Bend the tops of a wave over, softly, for warmth and overtones. */
const saturation = (push: number): Float32Array<ArrayBuffer> => Float32Array.from({ length: 2049 }, (_, i) => Math.tanh((i / 1024 - 1) * push))

/**
 * The 808: a sine that drops onto its note, bent until small speakers hear it
 * too. A note that starts while the one before still sounds slides over from it
 * instead of striking again, unless it is the same note.
 */
function sub808(out: Tone.ToneAudioNode): Voice {
  const ctx = out.context
  const level = gainNode(ctx, 0.28)
  Tone.connect(level, out)
  const bend = ctx.createWaveShaper()
  bend.curve = saturation(4)
  bend.connect(level)
  const rest = keepAwake(ctx, bend)
  // Mostly a sine. The little that sits above it is what a phone plays, which can't reach the sine itself.
  const wave = ctx.createPeriodicWave(new Float32Array(6), Float32Array.of(0, 1, 0.25, 0.14, 0.08, 0.05))

  const DECAY = 1.1
  const SLIDE = 0.018 // Time constant: within a few cents after 80 ms.
  const RING = 0.28 // What is left of a note once it is let go.
  type Struck = { osc: OscillatorNode; amp: GainNode; midi: number; ends: number; gone: number }
  let last: Struck | null = null
  let struck: Struck[] = []

  const fade = (note: Struck, time: number, speed: number, gone: number) => {
    note.amp.gain.setTargetAtTime(0, time, speed)
    note.amp.gain.setValueAtTime(0, gone)
    note.osc.stop(gone + 0.01)
    note.gone = gone
  }
  const cut = (note: Struck, time: number) => {
    if (note.gone <= time) return
    note.amp.gain.cancelScheduledValues(time)
    fade(note, time, CUT / 8, time + CUT)
  }
  const end = (time: number) => {
    if (!last) return
    last.ends = time
    fade(last, time, RING / 8, time + RING)
  }
  const strike = (midi: number, velocity: number, time: number) => {
    if (last) cut(last, time)
    const osc = ctx.createOscillator()
    osc.setPeriodicWave(wave)
    const amp = gainNode(ctx, 0, bend)
    osc.connect(amp)
    osc.onended = () => amp.disconnect()
    const hz = hertz(midi)
    osc.frequency.setValueAtTime(hz + 260, time)
    osc.frequency.setTargetAtTime(hz, time, 0.011)
    amp.gain.setValueAtTime(0, time)
    amp.gain.linearRampToValueAtTime(velocity, time + 0.0015)
    amp.gain.setTargetAtTime(0, time + 0.0015, DECAY)
    osc.start(time)
    last = { osc, amp, midi, ends: Infinity, gone: Infinity }
    struck = [...struck.filter((n) => n.gone > ctx.currentTime), last]
  }
  const slide = (midi: number, velocity: number, time: number) => {
    const note = last!
    const { osc, amp } = note
    // It was going to be let go; that is off.
    if (note.ends < Infinity && note.ends > ctx.currentTime) amp.gain.cancelScheduledValues(note.ends)
    osc.frequency.setTargetAtTime(hertz(midi), time, SLIDE)
    amp.gain.setTargetAtTime(velocity, time, 0.02)
    amp.gain.setTargetAtTime(0, time + 0.08, DECAY)
    Object.assign(note, { midi, ends: Infinity, gone: Infinity })
  }
  // Swing and loose timing leave small gaps between notes that touch.
  const still = (time: number, slack: number) => last !== null && last.ends + slack >= time
  const keys = new MonoStack()
  const since = new Map<string, number>()
  const hush = () => {
    for (const n of struck) cut(n, ctx.immediate())
    struck = []
    last = null
    keys.clear()
    since.clear()
  }
  return {
    trigger: (note, time, stepSeconds) => {
      const midi = pitchToMidi(note.pitch)
      if (midi === null) return
      if (still(time, stepSeconds * 0.35) && last!.midi !== midi) slide(midi, note.velocity, time)
      else strike(midi, note.velocity, time)
      end(time + Math.max(0.05, note.length * stepSeconds))
    },
    attack: (pitch, velocity) => {
      const midi = pitchToMidi(pitch)
      if (midi === null) return
      const time = soon(out)
      const sliding = since.size > 0 && last?.ends === Infinity
      keys.push(pitch)
      since.set(pitch, time)
      if (sliding) slide(midi, velocity, time)
      else strike(midi, velocity, time)
    },
    release: (pitch) => {
      const time = Math.max(soon(out), (since.get(pitch) ?? 0) + MIN_LIVE_GATE)
      since.delete(pitch)
      const next = keys.remove(pitch)
      if (next === null) end(time)
      else if (next && last) {
        last.osc.frequency.setTargetAtTime(hertz(pitchToMidi(next)!), time, SLIDE)
        last.midi = pitchToMidi(next)!
      }
    },
    hush,
    dispose: () => {
      hush()
      rest()
      for (const n of [bend, level]) n.disconnect()
    }
  }
}

/** Several notes swaying together: two delayed copies, one to each side, that drift in opposite directions. */
function chorus(ctx: Ctx, to: AudioNode, rate: number, amount: number) {
  const input = gainNode(ctx, 1)
  const both = ctx.createChannelMerger(2)
  both.connect(to)
  const drift = ctx.createOscillator()
  drift.frequency.value = rate
  // The low notes stay out of it, or they would lurch from side to side.
  const upper = ctx.createBiquadFilter()
  upper.type = 'highpass'
  upper.frequency.value = 260
  input.connect(upper)
  for (const side of [0, 1]) {
    gainInto(ctx, input, 0.75).connect(both, 0, side)
    const late = ctx.createDelay(0.05)
    late.delayTime.value = 0.013 + side * 0.004
    gainInto(ctx, drift, side ? -0.0022 : 0.0022).connect(late.delayTime)
    upper.connect(late)
    gainInto(ctx, late, amount).connect(both, 0, side)
  }
  drift.start()
  return { input, dispose: () => { drift.stop(); both.disconnect() } }
}
function gainInto(ctx: Ctx, from: AudioNode, value: number): GainNode {
  const g = gainNode(ctx, value)
  from.connect(g)
  return g
}

/** A narrow pulse, brighter and leaner than a square. */
function pulse(ctx: Ctx, width: number): PeriodicWave {
  const n = 64
  const [re, im] = [new Float32Array(n), new Float32Array(n)]
  for (let k = 1; k < n; k++) re[k] = (2 / (k * Math.PI)) * Math.sin(k * Math.PI * width)
  return ctx.createPeriodicWave(re, im)
}

/** The studio synths. */
function studioSynth(id: Instrument, out: Tone.ToneAudioNode): Player | null {
  const ctx = out.context
  const osc = (type: OscillatorType, hz: number, time: number, detune = 0) => {
    const o = ctx.createOscillator()
    o.type = type
    o.frequency.value = hz
    o.detune.value = detune
    o.start(time)
    return o
  }
  const lowpass = (hz: number, q: number, to: AudioNode) => {
    const f = ctx.createBiquadFilter()
    f.type = 'lowpass'
    f.frequency.value = Math.min(hz, 18000)
    f.Q.value = q
    f.connect(to)
    return f
  }
  /** Rise to `top` in `attack` seconds, then sink to `rest` of it. */
  const envelope = (param: AudioParam, time: number, top: number, attack: number, rest: number, decay: number) => {
    param.setValueAtTime(0, time)
    param.linearRampToValueAtTime(top, time + attack)
    param.setTargetAtTime(top * rest, time + attack, decay)
  }
  const level = gainNode(ctx, 1)
  Tone.connect(level, out)
  /** A wave that nothing listens to stands still. Listen to it at no volume, so it is where it should be when the next note comes. */
  const keepGoing = (wave: OscillatorNode) => gainInto(ctx, wave, 0).connect(level)
  // No two notes on an old synth were quite in tune.
  const adrift = () => (Math.random() - 0.5) * 4

  switch (id) {
    case 'warm-poly': {
      level.gain.value = 0.24
      const wash = chorus(ctx, level, 0.55, 0.65)
      return {
        into: wash.input,
        most: 8,
        strike: (midi, velocity, time, to) => {
          const hz = hertz(midi)
          const door = gainNode(ctx, 1, to)
          const amp = gainNode(ctx, 0, door)
          envelope(amp.gain, time, velocity, 0.025, 0.75, 0.5)
          const soft = lowpass(500 + velocity * 1700 + hz * 0.8, 1, amp)
          // The filter opens with the note and settles back.
          soft.detune.setValueAtTime(700, time)
          soft.detune.setTargetAtTime(0, time, 0.35)
          const saws = [osc('sawtooth', hz, time, -8 + adrift()), osc('sawtooth', hz, time, 8 + adrift())]
          for (const s of saws) s.connect(soft)
          const under = osc('triangle', hz / 2, time)
          under.connect(gainNode(ctx, 0.35, amp))
          return letGo([...saws, under], door, 0.22)
        },
        dispose: () => { wash.dispose(); level.disconnect() }
      }
    }
    case 'dark-pad': {
      level.gain.value = 0.36
      const wash = chorus(ctx, level, 0.23, 0.6)
      // One slow wave opens and closes every note's filter together.
      const tide = osc('sine', 0.11, 0)
      const swell = gainInto(ctx, tide, 800)
      keepGoing(tide)
      return {
        into: wash.input,
        most: 8,
        strike: (midi, velocity, time, to) => {
          const hz = hertz(midi)
          const door = gainNode(ctx, 1, to)
          const amp = gainNode(ctx, 0, door)
          envelope(amp.gain, time, velocity, 0.22, 0.85, 1)
          const muffled = lowpass(180 + velocity * 420 + hz * 0.6, 2, amp)
          swell.connect(muffled.detune)
          const saws = [osc('sawtooth', hz, time, -11 + adrift()), osc('sawtooth', hz, time, 11 + adrift())]
          for (const s of saws) s.connect(muffled)
          const note = letGo(saws, door, 0.35)
          const tidy = saws[0].onended
          saws[0].onended = (e) => { swell.disconnect(muffled.detune); tidy?.call(saws[0], e) }
          return note
        },
        dispose: () => { tide.stop(); wash.dispose(); level.disconnect() }
      }
    }
    case 'glass-bells':
      level.gain.value = 0.45
      return {
        into: level,
        most: 8,
        strike: (midi, velocity, time, to) => {
          const hz = hertz(midi)
          const door = gainNode(ctx, 1, to)
          // The bell itself, with a second one shaking its pitch: that is the clang at the start.
          const amp = gainNode(ctx, 0, door)
          envelope(amp.gain, time, velocity, 0.0015, 0, 0.42)
          const bell = osc('sine', hz, time)
          bell.connect(amp)
          const shake = osc('sine', hz * 3.5, time)
          const depth = gainInto(ctx, shake, 0)
          envelope(depth.gain, time, hz * 3.5 * (0.35 + velocity * 1.1), 0.001, 0, 0.07)
          depth.connect(bell.frequency)
          // A glint two octaves up.
          const glint = gainNode(ctx, 0, door)
          envelope(glint.gain, time, velocity * velocity * 0.3, 0.001, 0, 0.12)
          const high = osc('sine', hz * 4, time, 3)
          high.connect(glint)
          return letGo([bell, shake, high], door, 0.2, time + 3)
        },
        dispose: () => level.disconnect()
      }
    case 'soft-lead': {
      level.gain.value = 0.36
      const wobble = osc('sine', 5.2, 0)
      keepGoing(wobble)
      return {
        into: level,
        // Enough for one note to ring into the next, or a plain harmony.
        most: 4,
        strike: (midi, velocity, time, to) => {
          const hz = hertz(midi)
          const door = gainNode(ctx, 1, to)
          const amp = gainNode(ctx, 0, door)
          envelope(amp.gain, time, velocity, 0.018, 0.82, 0.25)
          const round = lowpass(250 + velocity * 2600 + hz, 0.5, amp)
          const body = osc('triangle', hz, time)
          body.connect(round)
          const edge = osc('sawtooth', hz, time, 5)
          edge.connect(gainNode(ctx, 0.22, round))
          // Vibrato creeps in once a note is held, the way a singer's does.
          const vibrato = gainInto(ctx, wobble, 0)
          vibrato.gain.setValueAtTime(0, time + 0.22)
          vibrato.gain.linearRampToValueAtTime(11, time + 0.7)
          for (const o of [body, edge]) vibrato.connect(o.detune)
          const note = letGo([body, edge], door, 0.07)
          const tidy = body.onended
          body.onended = (e) => { wobble.disconnect(vibrato); tidy?.call(body, e) }
          return note
        },
        dispose: () => { wobble.stop(); level.disconnect() }
      }
    }
    case 'pulse-bass': {
      level.gain.value = 0.42
      const wave = pulse(ctx, 0.28)
      return {
        into: level,
        most: 1,
        strike: (midi, velocity, time, to) => {
          const hz = hertz(midi)
          const door = gainNode(ctx, 1, to)
          const amp = gainNode(ctx, 0, door)
          envelope(amp.gain, time, velocity, 0.002, 0.62, 0.16)
          const snap = lowpass(180 + hz * 1.5, 5, amp)
          snap.detune.setValueAtTime(800 + velocity * 2900, time)
          snap.detune.setTargetAtTime(500, time, 0.075)
          const main = osc('sine', hz, time)
          main.setPeriodicWave(wave)
          main.connect(snap)
          const under = osc('triangle', hz, time)
          under.connect(gainNode(ctx, 0.5, amp))
          return letGo([main, under], door, 0.022)
        },
        dispose: () => level.disconnect()
      }
    }
    default:
      level.disconnect()
      return null
  }
}

/** Live notes start as soon as the browser can, not after the look-ahead scheduled notes get. */
const soon = (out: Tone.ToneAudioNode) => out.context.immediate() + 0.005

/** An instrument playing into `out`. */
export function makeVoice(instrument: Instrument, out: Tone.ToneAudioNode): Voice {
  const def = instrumentDef(instrument)
  if (def.kind === 'kit') {
    const kit = def.sounds ? sampledKit(def, out) : drumKit(out)
    return {
      trigger: kit.trigger,
      attack: (pitch, velocity) => kit.trigger({ pitch, start: 0, length: 1, velocity }, soon(out), 0),
      release: () => {},
      hush: () => {},
      dispose: () => kit.dispose()
    }
  }
  if (def.kind === 'hits') {
    const kit = hitsKit(def, out)
    return {
      trigger: kit.trigger,
      attack: (pitch, velocity) => kit.trigger({ pitch, start: 0, length: 1, velocity }, soon(out), 0),
      release: () => {},
      hush: () => kit.hush(),
      dispose: () => kit.dispose()
    }
  }
  if (def.kind === 'layered') return playing(layeredInstrument(def, out), out)
  if (def.studio) {
    if (instrument === 'sub-808') return sub808(out)
    const player = studioSynth(instrument, out)
    if (player) return playing(player, out)
  }
  const startedAt = new Map<string, number>()
  const skip = (pitch: string, err: unknown) => console.warn('note skipped', pitch, err)
  if (def.kind === 'sampled') {
    const inst = sampledInstrument(def, out)
    return {
      trigger: (note, time, stepSeconds) => {
        try {
          inst.triggerAttackRelease(note.pitch, Math.max(0.03, note.length * stepSeconds * 0.95), time, note.velocity)
        } catch (err) { skip(note.pitch, err) }
      },
      attack: (pitch, velocity) => {
        const t = soon(out)
        startedAt.set(pitch, t)
        try { inst.triggerAttack(pitch, t, velocity) } catch (err) { skip(pitch, err) }
      },
      release: (pitch) => {
        const t = Math.max(soon(out), (startedAt.get(pitch) ?? 0) + MIN_LIVE_GATE)
        startedAt.delete(pitch)
        try { inst.triggerRelease(pitch, t) } catch { /* nothing held */ }
      },
      hush: () => inst.releaseAll(),
      dispose: () => inst.dispose()
    }
  }
  const synth = melodic(instrument, out)
  synth.volume.value = -8
  // One-voice synths (bass) play the newest held key and fall back to the
  // previous one on release, instead of going silent while a key is still down.
  const mono = synth instanceof Tone.MonoSynth ? new MonoStack() : null
  let monoReleaseAt = 0
  return {
    trigger: (note, time, stepSeconds) => {
      synth.triggerAttackRelease(note.pitch, Math.max(0.03, note.length * stepSeconds * 0.95), time, note.velocity)
    },
    attack: (pitch, velocity) => {
      try {
        mono?.push(pitch)
        // Don't let a pending short-note release on the bass cut this new note.
        const t = Math.max(soon(out), mono ? monoReleaseAt + 0.002 : 0)
        startedAt.set(pitch, t)
        synth.triggerAttack(pitch, t, velocity)
      } catch (err) { skip(pitch, err) }
    },
    release: (pitch) => {
      const t = Math.max(soon(out), (startedAt.get(pitch) ?? 0) + MIN_LIVE_GATE)
      startedAt.delete(pitch)
      if (synth instanceof Tone.MonoSynth) {
        const next = mono!.remove(pitch)
        if (next === null) {
          monoReleaseAt = t
          synth.triggerRelease(t)
        } else if (next) synth.setNote(next, t)
      } else synth.triggerRelease(pitch, t)
    },
    hush: () => {
      if (synth instanceof Tone.PolySynth) synth.releaseAll()
      else synth.triggerRelease()
    },
    dispose: () => { synth.dispose() }
  }
}

/** A few notes that show off an instrument: a groove for kits, an arpeggio otherwise. */
export function auditionPhrase(id: Instrument): Note[] {
  const def = instrumentDef(id)
  const n = (pitch: string, start: number, length = 1, velocity = 0.8): Note => ({ pitch, start, length, velocity })
  if (def.role === 'drums') {
    const kit: DrumSound[] = ['kick', 'hat', 'snare', 'hat', 'kick', 'kick', 'snare', 'openhat']
    return kit.filter((d) => (DRUM_SOUNDS as readonly string[]).includes(d)).map((d, i) => n(d, i * 2, 1, d === 'hat' ? 0.6 : 0.9))
  }
  // A C in the middle of the instrument's comfortable range.
  const root = Math.round((def.home[0] + def.home[1]) / 2 / 12) * 12
  if (def.role === 'bass') return [n(midiToPitch(root), 0, 3), n(midiToPitch(root + 7), 4, 3), n(midiToPitch(root + 12), 8, 2), n(midiToPitch(root), 12, 4)]
  return [
    ...[0, 4, 7, 12].map((iv, i) => n(midiToPitch(root + iv), i * 2, 2)),
    ...[0, 4, 7].map((iv) => n(midiToPitch(root + iv), 8, 8, 0.7))
  ]
}

