// A test singer with known pitch: a glottal pulse train through moving
// formants, with vibrato, drift, scoops, jitter, breath and consonants. Slow
// next to a real synthesizer, but every sample's true pitch is known.

export type TestVowel = 'a' | 'e' | 'i' | 'o' | 'u'
export type Onset = '' | 'm' | 'l' | 'z' | 's' | 't' | 'k'

export interface TestNote {
  midi: number
  /** Seconds, consonant included. */
  dur: number
  /** How far off the note is sung, cents. */
  cents?: number
  vowel?: TestVowel
  onset?: Onset
  /** Silence before the note, seconds. */
  gap?: number
  /** Starts this many cents below and slides up. */
  scoop?: number
  /** Slow wander across the note, cents. */
  drift?: number
  /** Hz and cents either side. */
  vibrato?: [rate: number, depth: number]
}

export interface TestVoice {
  sampleRate: number
  /** 1 is a man's vocal tract, about 1.17 a woman's. */
  formants?: number
  /** 0..1 */
  breath?: number
  /** Random change from one pulse to the next, as a share of the period. */
  jitter?: number
  shimmer?: number
  seed?: number
  /** Loudest sample, 0..1. */
  level?: number
  /** Moves the pitch without touching anything else: the sound a perfect pitch shifter would make. */
  shift?: number
  /** Moves the formants the same way, in semitones. */
  formantShift?: number
}

export interface Sung {
  x: Float32Array
  /** True pitch in MIDI per sample, NaN where unvoiced. */
  pitch: Float32Array
  /** `centre` is the pitch the note was really sung at. */
  notes: { from: number; to: number; midi: number; centre: number }[]
}

const FORMANTS: Record<TestVowel | 'm' | 'l', number[]> = {
  a: [750, 1150, 2600, 3500, 4600], e: [500, 1800, 2500, 3500, 4600], i: [290, 2250, 2950, 3600, 4600],
  o: [450, 850, 2550, 3400, 4600], u: [320, 800, 2300, 3400, 4600], m: [250, 1050, 2200, 3300, 4600], l: [360, 1300, 2700, 3500, 4600]
}
const WIDTHS = [70, 90, 130, 180, 250, 320, 380, 440, 500, 560]
/** Above the vowel's own formants the vocal tract keeps ringing about every kilohertz. */
const UPPER = [5700, 6800, 7900, 9000, 10100]

export function random(seed: number) {
  let s = seed >>> 0 || 1
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** One period of glottal flow derivative (Liljencrants-Fant shape): a slow opening and a sharp closure. */
function pulse(open: number, back: number): Float64Array {
  const N = 4096
  const out = new Float64Array(N)
  const peak = open * 0.72
  const grow = 2.2 / open
  const w = Math.PI / peak
  const end = Math.exp(grow * open) * Math.sin(w * open)
  let sum = 0
  for (let i = 0; i < N; i++) {
    const t = i / N
    out[i] = t < open ? Math.exp(grow * t) * Math.sin(w * t) / -end : -Math.exp(-(t - open) / back)
    sum += out[i]
  }
  for (let i = 0; i < N; i++) out[i] -= sum / N
  return out
}

export function sing(list: TestNote[], v: TestVoice): Sung {
  const OS = 2
  const sr = v.sampleRate * OS
  const rnd = random(v.seed ?? 7)
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd())
  const scale = (v.formants ?? 1) * 2 ** ((v.formantShift ?? 0) / 12)
  const table = pulse((v.formants ?? 1) > 1.08 ? 0.68 : 0.58, (v.formants ?? 1) > 1.08 ? 0.035 : 0.02)
  const breath = v.breath ?? 0.05
  const jitter = v.jitter ?? 0.004
  const shimmer = v.shimmer ?? 0.03

  // Where everything happens.
  const LEN: Record<Onset, number> = { '': 0, m: 0.07, l: 0.06, z: 0.08, s: 0.1, t: 0.07, k: 0.075 }
  let at = 0.15
  const spots = list.map((n) => {
    const start = at + (n.gap ?? 0)
    at = start + n.dur
    const onset = n.onset ?? ''
    const noisy = onset === 's' || onset === 't' || onset === 'k'
    return { ...n, onset, noisy, start, end: at, sings: start + (noisy ? LEN[onset] : 0), vowelFrom: start + LEN[onset], centre: n.midi + (n.cents ?? 0) / 100 }
  })
  const total = Math.ceil((at + 0.2) * sr)
  const raw = new Float64Array(total)
  const pitch = new Float32Array(Math.floor(total / OS)).fill(NaN)

  let phase = 0
  let wobble = 1
  let loud = 1
  const y1 = new Float64Array(10)
  const y2 = new Float64Array(10)
  const f = [...FORMANTS.a, ...UPPER].map((x) => x * scale)
  let hiss1 = 0
  let hiss2 = 0
  let k = 0
  const smooth = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x))
  for (let i = 0; i < total; i++) {
    const t = i / sr
    while (k < spots.length - 1 && t >= spots[k].end) k++
    const n = spots[k]
    const prev = spots[k - 1]
    const next = spots[k + 1]
    const joined = !!prev && !n.gap && !n.noisy
    const joins = !!next && !next.gap && !next.noisy
    const inside = t >= n.sings && t < n.end
    let source = 0
    let noise = 0
    let hz = 0
    if (inside) {
      const u = t - n.sings
      const curve = (s: typeof n, time: number) => {
        const w = time - s.sings
        let m = s.centre
        if (s.scoop && !(s === n && joined)) m -= (s.scoop / 100) * (1 - smooth(w / 0.12))
        if (s.drift) m += (s.drift / 100) * Math.sin((2 * Math.PI * w) / Math.max(0.8, s.end - s.sings))
        if (s.vibrato) m += (s.vibrato[1] / 100) * smooth((w - 0.15) / 0.2) * Math.sin(2 * Math.PI * s.vibrato[0] * w)
        return m
      }
      let m = curve(n, t)
      // Notes sung in one breath slide into each other.
      const G = 0.035
      if (joined && u < G) m = curve(prev, t) + (m - curve(prev, t)) * smooth((u + G) / (2 * G))
      if (joins && n.end - t < G) m += (curve(next!, t) - m) * smooth((G - (n.end - t)) / (2 * G))
      if (i % OS === 0) pitch[i / OS] = m + (v.shift ?? 0)
      hz = 440 * 2 ** ((m + (v.shift ?? 0) - 69) / 12)
      phase += (hz * wobble) / sr
      if (phase >= 1) {
        phase -= 1
        wobble = 1 + jitter * gauss()
        loud = 1 + shimmer * gauss()
      }
      const at = phase * 4096
      const a = at | 0
      const env = Math.min(joined ? 1 : smooth(u / 0.03), joins ? 1 : smooth((n.end - t) / 0.06))
      const quiet = t < n.vowelFrom ? (n.onset === 'z' ? 0.35 : 0.5) : 1
      const flow = table[a & 4095] + (table[(a + 1) & 4095] - table[a & 4095]) * (at - a)
      // Breath rushes through while the folds are open.
      source = (flow * loud + breath * gauss() * (phase < 0.6 ? 1 : 0.3)) * env * quiet
      if (n.onset === 'z' && t < n.vowelFrom) noise = 0.5 * smooth(u / 0.02) * smooth((n.vowelFrom - t) / 0.02)
    } else if (n.noisy && t >= n.start && t < n.sings) {
      const u = t - n.start
      const left = n.sings - t
      if (n.onset === 's') noise = 0.9 * smooth(u / 0.02) * smooth(left / 0.02)
      else if (left < 0.03) noise = (n.onset === 't' ? 1.2 : 0.8) * Math.exp(-(0.03 - left) / 0.009)
      phase = 0
    }
    // Formants slide to where the mouth is going.
    const mouth = FORMANTS[t < n.vowelFrom && (n.onset === 'm' || n.onset === 'l') ? n.onset : n.vowel ?? 'a']
    let y = source
    for (let j = 0; j < 10; j++) {
      if (j < 5) f[j] += (mouth[j] * scale - f[j]) * (1 / (0.012 * sr))
      const r = Math.exp((-Math.PI * WIDTHS[j]) / sr)
      const b = 2 * r * Math.cos((2 * Math.PI * f[j]) / sr)
      const c = -r * r
      const out = (1 - b - c) * y + b * y1[j] + c * y2[j]
      y2[j] = y1[j]
      y1[j] = out
      y = out
    }
    // Consonant noise: brighter for s, z and t, darker for k.
    const g = gauss()
    hiss1 += ((n.onset === 'k' ? 0.2 : 0.55) * (g - hiss1))
    hiss2 += 0.12 * (hiss1 - hiss2)
    raw[i] = y + noise * 0.25 * (n.onset === 'k' ? hiss1 * 1.6 : g - hiss1 - hiss2) + 0.00005 * gauss()
  }
  const x = halve(raw)
  const top = x.reduce((a, s) => Math.max(a, Math.abs(s)), 0)
  for (let i = 0; i < x.length; i++) x[i] *= (v.level ?? 0.5) / top
  return { x, pitch, notes: spots.map((s) => ({ from: s.vowelFrom, to: s.end, midi: s.midi, centre: s.centre + (v.shift ?? 0) })) }
}

/** Low-pass and keep every second sample. */
function halve(x: Float64Array): Float32Array {
  const M = 31
  const h = Array.from({ length: 2 * M + 1 }, (_, i) => {
    const n = i - M
    const s = n === 0 ? 0.46 : Math.sin(Math.PI * 0.46 * n) / (Math.PI * n)
    return s * (0.42 + 0.5 * Math.cos((Math.PI * n) / M) + 0.08 * Math.cos((2 * Math.PI * n) / M))
  })
  const out = new Float32Array(Math.floor(x.length / 2))
  for (let i = 0; i < out.length; i++) {
    let s = 0
    for (let j = -M; j <= M; j++) {
      const o = 2 * i + j
      if (o >= 0 && o < x.length) s += x[o] * h[j + M]
    }
    out[i] = s
  }
  return out
}

export const MAN = { formants: 1, breath: 0.04 }
export const WOMAN = { formants: 1.17, breath: 0.08 }
