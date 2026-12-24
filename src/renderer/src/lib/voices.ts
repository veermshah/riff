import * as Tone from 'tone'
import { DRUM_SOUNDS, midiToPitch, type DrumSound, type Instrument, type Note } from '@shared/song'
import { MonoStack } from '@shared/liveNotes'
import { instrumentDef, sampleGainDb, type KitDef, type SampledDef } from '@shared/instruments'
import { primeNoise } from './repeatable'
import { loadInstrument, loadedSamples, type KitSet, type SampleSet } from './samples'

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
  const fallback = new Tone.PolySynth(Tone.Synth, {
    oscillator: { type: 'triangle' },
    envelope: { attack: 0.005, decay: 0.3, sustain: 0.4, release: Math.min(def.release, 0.8) }
  }).connect(out)
  fallback.volume.value = -10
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

