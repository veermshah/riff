// The few sound tools the sample scripts need. Audio is a list of channels,
// each a Float32Array at 44.1 kHz. Nothing here changes its input.

import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export const RATE = 44100
export const db = (v) => 20 * Math.log10(Math.max(v, 1e-9))
export const gain = (d) => 10 ** (d / 20)
export const hz = (midi) => 440 * 2 ** ((midi - 69) / 12)
const secs = (s) => Math.round(s * RATE)

/** Chance that comes out the same every time (mulberry32). */
export function random(seed) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = Math.imul(s ^ (s >>> 15), s | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// -- Files -------------------------------------------------------------------------

/** All channels of a sound file, converted to 44.1 kHz. */
export function decode(file, seconds) {
  const channels = Number(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=channels', '-of', 'csv=p=0', file], { encoding: 'utf8' }).split('\n')[0])
  const cut = seconds ? ['-t', String(seconds)] : []
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-vn', ...cut, '-af', `aresample=${RATE}:filter_size=64:cutoff=0.97`, '-f', 'f32le', '-'], { maxBuffer: 1 << 30 })
  const all = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + (raw.length & ~3)))
  const n = Math.floor(all.length / channels)
  return Array.from({ length: channels }, (_, c) => Float32Array.from({ length: n }, (_, i) => all[i * channels + c]))
}

/** 16-bit WAV: no padding in front, so a hit lands exactly on time. */
export function writeWav(file, ch) {
  const n = ch[0].length
  const b = Buffer.alloc(44 + n * ch.length * 2)
  b.write('RIFF', 0); b.writeUInt32LE(b.length - 8, 4); b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(ch.length, 22)
  b.writeUInt32LE(RATE, 24); b.writeUInt32LE(RATE * ch.length * 2, 28); b.writeUInt16LE(ch.length * 2, 32); b.writeUInt16LE(16, 34)
  b.write('data', 36); b.writeUInt32LE(n * ch.length * 2, 40)
  for (let i = 0, p = 44; i < n; i++) for (const c of ch) { b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, c[i])) * 32767), p); p += 2 }
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, b)
}

/** MP3 at LAME's variable quality `q` (0 best, 9 smallest). Its header says how much padding players should drop. */
export function writeMp3(file, ch, q) {
  const n = ch[0].length
  const all = new Float32Array(n * ch.length)
  ch.forEach((c, k) => { for (let i = 0; i < n; i++) all[i * ch.length + k] = c[i] })
  mkdirSync(dirname(file), { recursive: true })
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'f32le', '-ar', String(RATE), '-ac', String(ch.length), '-i', '-', '-c:a', 'libmp3lame', '-q:a', String(q), '-map_metadata', '-1', '-id3v2_version', '0', '-fflags', '+bitexact', '-flags:a', '+bitexact', file], { input: Buffer.from(all.buffer), maxBuffer: 1 << 28 })
}

// -- Shaping ------------------------------------------------------------------------

export const each = (ch, fn) => ch.map((c, k) => fn(c, k))
export const scale = (ch, g) => ch.map((c) => c.map((v) => v * g))
export const mono = (ch) => [Float32Array.from(ch[0], (_, i) => ch.reduce((a, c) => a + c[i], 0) / ch.length)]
export const cut = (ch, from, to) => ch.map((c) => c.slice(Math.max(0, secs(from)), secs(to)))
export const silence = (seconds, channels = 1) => Array.from({ length: channels }, () => new Float32Array(secs(seconds)))

/** Sounds on top of each other: [sound, level, seconds late, pan]. As long as the longest. */
export function mix(...parts) {
  const wide = parts.some(([ch, , , pan]) => ch.length > 1 || pan)
  const n = Math.max(...parts.map(([ch, , late = 0]) => ch[0].length + secs(late)))
  const out = Array.from({ length: wide ? 2 : 1 }, () => new Float32Array(n))
  for (const [ch, level = 1, late = 0, pan = 0] of parts) {
    out.forEach((o, k) => {
      const c = ch[k] ?? ch[0]
      const g = level * (wide ? Math.min(1, 1 + (k ? pan : -pan)) : 1)
      for (let i = 0, at = secs(late); i < c.length; i++) o[i + at] += c[i] * g
    })
  }
  return out
}

/** A standard filter (the audio cookbook's); `boost` in dB for peak and shelves. */
export function filter(ch, type, freq, q = 0.707, boost = 0) {
  const w = (2 * Math.PI * Math.min(freq, RATE * 0.49)) / RATE
  const [s, c, A] = [Math.sin(w), Math.cos(w), 10 ** (boost / 40)]
  const al = s / (2 * q)
  const r = 2 * Math.sqrt(A) * al
  const [b0, b1, b2, a0, a1, a2] = {
    lowpass: [(1 - c) / 2, 1 - c, (1 - c) / 2, 1 + al, -2 * c, 1 - al],
    highpass: [(1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + al, -2 * c, 1 - al],
    bandpass: [al, 0, -al, 1 + al, -2 * c, 1 - al],
    peak: [1 + al * A, -2 * c, 1 - al * A, 1 + al / A, -2 * c, 1 - al / A],
    low: [A * (A + 1 - (A - 1) * c + r), 2 * A * (A - 1 - (A + 1) * c), A * (A + 1 - (A - 1) * c - r), A + 1 + (A - 1) * c + r, -2 * (A - 1 + (A + 1) * c), A + 1 + (A - 1) * c - r],
    high: [A * (A + 1 + (A - 1) * c + r), -2 * A * (A - 1 + (A + 1) * c), A * (A + 1 + (A - 1) * c - r), A + 1 - (A - 1) * c + r, 2 * (A - 1 - (A + 1) * c), A + 1 - (A - 1) * c - r]
  }[type]
  return each(ch, (x) => {
    const y = new Float32Array(x.length)
    let [x1, x2, y1, y2] = [0, 0, 0, 0]
    for (let i = 0; i < x.length; i++) {
      const v = (b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0
      x2 = x1; x1 = x[i]; y2 = y1; y1 = v
      y[i] = v
    }
    return y
  })
}

/** Several filters in a row: [type, frequency, q, boost]. */
export const chain = (ch, ...filters) => filters.reduce((a, f) => filter(a, ...f), ch)

const HALF = 24
/** Play faster (ratio above 1: shorter and higher) or slower, by careful interpolation. */
export function resample(ch, ratio) {
  if (Math.abs(ratio - 1) < 1e-7) return ch
  const top = Math.min(1, 1 / ratio) * 0.97
  const half = Math.ceil(HALF * Math.max(1, ratio))
  // The interpolation curve, worked out once in fine steps.
  const FINE = 512
  const curve = Float64Array.from({ length: half * FINE + 2 }, (_, i) => {
    const d = i / FINE
    return d >= half ? 0 : (d ? Math.sin(Math.PI * d * top) / (Math.PI * d) : top) * (0.5 + 0.5 * Math.cos((Math.PI * d) / half))
  })
  return each(ch, (x) => {
    const y = new Float32Array(Math.floor(x.length / ratio))
    for (let i = 0; i < y.length; i++) {
      const p = i * ratio
      const from = Math.max(0, Math.ceil(p - half))
      const to = Math.min(x.length - 1, Math.floor(p + half))
      let v = 0
      for (let k = from; k <= to; k++) {
        const d = Math.abs(p - k) * FINE
        const j = d | 0
        v += x[k] * (curve[j] + (curve[j + 1] - curve[j]) * (d - j))
      }
      y[i] = v
    }
    return y
  })
}

/** Bend the wave with `fn`, at four times the rate so what it adds doesn't fold back down as false notes. */
export function drive(ch, fn) {
  const up = resample(ch, 0.25)
  return resample(each(up, (x) => x.map(fn)), 4)
}

/** Even out loud and soft: everything above `over` dB is turned down by `ratio`. Listens to all channels at once. */
export function squash(ch, over, ratio, attack = 0.005, release = 0.12) {
  const [a, r] = [Math.exp(-1 / (attack * RATE)), Math.exp(-1 / (release * RATE))]
  const out = ch.map((c) => new Float32Array(c.length))
  let level = 0
  for (let i = 0; i < ch[0].length; i++) {
    let v = 0
    for (const c of ch) v = Math.max(v, Math.abs(c[i]))
    level = v > level ? a * level + (1 - a) * v : r * level + (1 - r) * v
    const g = gain(Math.min(0, (over - db(level)) * (1 - 1 / ratio)))
    ch.forEach((c, k) => { out[k][i] = c[i] * g })
  }
  return out
}

/** Keep peaks under `top` (linear) by rounding them off rather than cutting them. */
export function round(ch, top = gain(-1)) {
  if (peak(ch) <= top) return ch
  const knee = top * 0.7
  const soft = drive(ch, (v) => {
    const a = Math.abs(v)
    return a <= knee ? v : Math.sign(v) * (knee + (top - knee) * Math.tanh((a - knee) / (top - knee)))
  })
  return scale(soft, Math.min(1, top / peak(soft)))
}

/** Fade the ends: `head` seconds in, `tail` seconds out along half a cosine. */
export function fade(ch, head, tail) {
  const [h, t] = [secs(head), secs(tail)]
  return each(ch, (x) => x.map((v, i) => {
    const left = x.length - 1 - i
    return v * (i < h ? (i + 1) / (h + 1) : 1) * (left < t ? 0.5 - 0.5 * Math.cos((Math.PI * left) / t) : 1)
  }))
}

/** Multiply by a curve of time: fn(seconds) gives the level. */
export const shape = (ch, fn) => each(ch, (x) => x.map((v, i) => v * fn(i / RATE)))

/** One sound rung through another, such as a room. */
export function convolve(ch, room) {
  const n = ch[0].length + room[0].length
  const size = 2 ** Math.ceil(Math.log2(n))
  const wide = Math.max(ch.length, room.length)
  return Array.from({ length: wide }, (_, k) => {
    const [a, b] = [spectrum(ch[k] ?? ch[0], size), spectrum(room[k] ?? room[0], size)]
    const [re, im] = [new Float64Array(size), new Float64Array(size)]
    for (let i = 0; i < size; i++) {
      // Swapping the parts turns the forward transform into the backward one.
      im[i] = a.re[i] * b.re[i] - a.im[i] * b.im[i]
      re[i] = a.re[i] * b.im[i] + a.im[i] * b.re[i]
    }
    fft(re, im)
    return Float32Array.from({ length: n }, (_, i) => im[i] / size)
  })
}

// -- Measuring ----------------------------------------------------------------------

export function fft(re, im) {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]] }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1
    const step = (-2 * Math.PI) / len
    for (let k = 0; k < half; k++) {
      const [c, s] = [Math.cos(step * k), Math.sin(step * k)]
      for (let i = k; i < n; i += len) {
        const j = i + half
        const xr = re[j] * c - im[j] * s
        const xi = re[j] * s + im[j] * c
        re[j] = re[i] - xr; im[j] = im[i] - xi
        re[i] += xr; im[i] += xi
      }
    }
  }
}

export function spectrum(x, size, hann = false) {
  const [re, im] = [new Float64Array(size), new Float64Array(size)]
  const n = Math.min(size, x.length)
  for (let i = 0; i < n; i++) re[i] = x[i] * (hann ? 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n) : 1)
  fft(re, im)
  return { re, im }
}

export const peak = (ch) => ch.reduce((a, c) => c.reduce((m, v) => Math.max(m, Math.abs(v)), a), 0)

/** Average power of the first `seconds`, in dB, as the older instruments were measured (both channels as one). */
export function rms(ch, seconds = 0.6, from = 0) {
  const [x] = mono(cut(ch, from, from + seconds))
  return db(Math.sqrt(x.reduce((a, v) => a + v * v, 0) / Math.max(1, x.length)))
}

/** How loud a hit sounds, in dB: its energy after the ear's own emphasis (the K curve of loudness meters). */
export function hitLoudness(ch) {
  const k = chain(ch, ['high', 1682, 0.707, 4], ['highpass', 38, 0.5])
  const energy = k.reduce((a, c) => a + c.slice(0, secs(0.4)).reduce((s, v) => s + v * v, 0), 0) * (ch.length === 1 ? 2 : 1)
  return 10 * Math.log10(energy / secs(0.4) + 1e-12)
}

/** Where the energy sits, in Hz: higher is brighter. */
export function centroid(ch, seconds = 0.4, from = 0) {
  const [x] = mono(cut(ch, from, from + seconds))
  const { re, im } = spectrum(x, 32768, false)
  let [sum, all] = [0, 0]
  for (let i = 1; i < 16384; i++) {
    const m = re[i] ** 2 + im[i] ** 2
    sum += m * i; all += m
  }
  return ((sum / all) * RATE) / 32768
}

/** Seconds until the sound first comes within `below` dB of its loudest moment. */
export function onset(ch, below = 30, within = 1) {
  const top = peak(cut(ch, 0, within)) * gain(-below)
  const n = ch[0].length
  for (let i = 0; i < n; i++) if (ch.some((c) => Math.abs(c[i]) >= top)) return i / RATE
  return n / RATE
}

/** Strength of one frequency in a windowed stretch of sound. */
function strength(x, freq) {
  const w = (2 * Math.PI * freq) / RATE
  let [re, im] = [0, 0]
  for (let i = 0; i < x.length; i++) {
    re += x[i] * Math.cos(w * i)
    im -= x[i] * Math.sin(w * i)
  }
  return Math.hypot(re, im)
}

/**
 * How far a note is out of tune, in cents, from its first few overtones: each
 * is found to a fraction of a cent, and the strong ones count most. Notes that
 * `sway` (vibrato, several players) are placed where their energy is centred.
 */
export function cents(ch, midi, { from = 0.12, seconds = 0.8, reach = 70, sway = false } = {}) {
  const [raw] = mono(cut(ch, from, from + seconds))
  const x = raw.map((v, i) => v * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / raw.length)))
  const f0 = hz(midi)
  let [sum, all] = [0, 0]
  for (let k = 1; k <= 4 && f0 * k < 5000; k++) {
    const at = (c) => strength(x, f0 * k * 2 ** (c / 1200))
    if (sway) {
      let [mean, power] = [0, 0]
      for (let c = -60; c <= 60; c += 3) { const v = at(c) ** 2; mean += v * c; power += v }
      sum += (mean / power) * (power / k); all += power / k
      continue
    }
    let best = 0
    let top = -1
    const step = Math.max(2, Math.min(10, (1200 * Math.log2(1 + 0.6 / (seconds * f0 * k)))))
    for (let c = -reach; c <= reach; c += step) { const v = at(c); if (v > top) { top = v; best = c } }
    for (let s = step / 2; s > 0.05; s /= 2) for (const c of [best - s, best + s]) { const v = at(c); if (v > top) { top = v; best = c } }
    const weight = top ** 2 / k
    sum += best * weight; all += weight
  }
  return sum / all
}
