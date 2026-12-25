// How each recorded studio instrument is made from its sources. A recipe gives
// back one note at one strength: in tune, starting at once, coloured, and as
// long as it should be. Loudness is evened out afterwards, in studio-samples.mjs.

import { readFileSync } from 'node:fs'
import { cents, chain, cut, decode, drive, each, fade, filter, gain, hz, mix, onset, peak, random, RATE, resample, rms, scale, shape, squash } from './dsp.mjs'
import { source } from './sources.mjs'

const NAMES = { c: 0, db: 1, 'c#': 1, d: 2, eb: 3, 'd#': 3, e: 4, f: 5, gb: 6, 'f#': 6, g: 7, ab: 8, 'g#': 8, a: 9, bb: 10, 'a#': 10, b: 11 }
/** "F#3" as a note number, for a library that calls middle C `C<middle>`. */
const midi = (name, middle = 4) => {
  const [, note, octave] = name.toLowerCase().match(/^([a-g][b#]?)(-?\d)$/)
  return NAMES[note] + 12 * (Number(octave) + 5 - middle)
}
const nearest = (list, m) => list.reduce((a, b) => (Math.abs(b - m) < Math.abs(a - m) ? b : a))
/** A value that slides between points: [[note, value], ...]. */
const along = (points, m) => {
  for (let i = 1; i < points.length; i++) {
    const [[a, x], [b, y]] = [points[i - 1], points[i]]
    if (m <= b) return x + (y - x) * Math.max(0, Math.min(1, (m - a) / (b - a)))
  }
  return points.at(-1)[1]
}

/** Cut the quiet before a note starts, leaving a millisecond. */
const starting = (ch, below = 31) => cut(ch, onset(ch, below, 0.5) - 0.001, 1e6)

/**
 * A recording of note `from` turned into note `to`, with its own tuning error
 * taken out. `keep` leaves that share of it (pianos are tuned a little wide).
 */
function tuned(ch, from, to, keep = 0, listen = {}) {
  const off = cents(ch, from, listen)
  const want = Math.max(-5, Math.min(5, off * keep))
  return resample(ch, 2 ** ((to - from) / 12 + (want - off) / 1200))
}

/** Stop at `seconds`, or sooner once it has died away. */
function ending(ch, seconds, tail = 1, quiet = 58) {
  const [x] = ch.length > 1 ? [ch[0].map((v, i) => Math.max(Math.abs(v), Math.abs(ch[1][i])))] : ch
  const floor = peak(ch) * gain(-quiet)
  let last = x.length - 1
  while (last > 0 && Math.abs(x[last]) < floor) last--
  const to = Math.min(seconds, last / RATE, x.length / RATE)
  return fade(cut(ch, 0, to), 0.0005, Math.min(tail, to / 3))
}

// -- Pianos ---------------------------------------------------------------------------

const PIANO_NOTES = Array.from({ length: 29 }, (_, i) => 21 + i * 3).filter((m) => m >= 33 && m <= 108)
const pianoName = (m) => `${['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'][m % 12]}${Math.floor(m / 12) - 1}`

/**
 * The two microphones stood apart, so on some notes they cancel each other when
 * a phone plays both through one speaker (by up to 12 dB), and notes jump from
 * side to side. Slide one against the other by up to a millisecond and a bit to
 * line them up, and give each note its place: low left, high right.
 */
function linedUp([l, r], m) {
  const n = Math.min(RATE, l.length - 200)
  const power = (x) => { let s = 0; for (let i = 0; i < n; i++) s += x[i + 100] ** 2; return s }
  let [best, top] = [0, -Infinity]
  for (let s = -64; s <= 64; s++) {
    let v = 0
    for (let i = 0; i < n; i += 2) v += l[i + 100] * r[i + 100 + s]
    if (v > top) { top = v; best = s }
  }
  const moved = best >= 0 ? [l.slice(0, l.length - best), r.slice(best)] : [l.slice(-best), r.slice(0, r.length + best)]
  const lean = along([[24, 1.5], [60, 0], [96, -1.5]], m)
  const now = 10 * Math.log10(power(moved[0]) / power(moved[1]))
  return [scale([moved[0]], gain((lean - now) / 2))[0], scale([moved[1]], gain((now - lean) / 2))[0]]
}

async function grand(m, layer) {
  const from = nearest(PIANO_NOTES, m)
  const ch = starting(decode(await source(`salamander:Samples/${pianoName(from)}v${[3, 9, 14][layer]}.flac`), 12))
  // A piano on a record is brighter than one in a room, and brighter still when it is played hard.
  return chain(starting(linedUp(tuned(ch, from, m, 0.35), m)), ['high', 2600, 0.6, [-1, 4, 6][layer]], ['peak', 320, 0.8, -1.5])
}

const FELT_NOTES = Array.from({ length: 45 }, (_, i) => 21 + i * 2)
async function felt(m, layer) {
  const from = nearest(FELT_NOTES, m)
  const name = pianoName(from).replace(/-?\d+$/, (o) => Number(o) - 1)
  const ch = starting(decode(await source(`vcsl:Chordophones/Zithers/Upright Piano, Knight/Sustains/Player_vl${layer + 1}_rr1_${name}.wav`), 12))
  // The strip of felt takes the edge off the hammer: less top, a rounder middle.
  const soft = along([[36, 1500], [60, 2100], [84, 3000], [96, 3800]], m) * [0.8, 1.15][layer]
  const dull = chain(linedUp(tuned(ch, from, m, 0.35), m), ['lowpass', soft, 0.6], ['lowpass', soft * 2.2, 0.6], ['low', 180, 0.7, 2], ['peak', 420, 0.8, 1.5], ['highpass', 45, 0.7])
  // The microphone is close enough to hear the key go down: a soft knock, a little different each time.
  const chance = random(m * 7 + layer)
  const knock = chain([Float32Array.from({ length: RATE * 0.09 }, (_, i) => (chance() * 2 - 1) * Math.exp(-i / RATE / 0.014) * Math.min(1, i / 60))], ['lowpass', 520, 0.7], ['highpass', 90, 0.7])
  const level = peak(dull)
  return mix([dull], [knock, (level * [0.16, 0.12][layer]) / peak(knock)])
}

const RHODES = { 29: 'F1', 35: 'B1', 40: 'E2', 45: 'A2', 50: 'D3', 55: 'G3', 59: 'B3', 62: 'D4', 65: 'F4', 71: 'B4', 76: 'E5', 81: 'A5', 86: 'D6', 91: 'G6', 96: 'C7' }
async function rhodes(m, layer) {
  // Its strengths count down from 1, the hardest, and the upper notes were not recorded at every one.
  const take = [5, m >= 81 ? 4 : m >= 71 ? 2 : 3, m >= 81 ? 2 : 1][layer]
  const ch = starting(decode(await source(`rhodes:jRhodes3d-st/A_${String(m).padStart(3, '0')}__${RHODES[m]}_${take}-ST.flac`), 12))
  // The amplifier it would have been played through: warm when stroked, barking when hit.
  const warm = drive(scale(tuned(ch, m, m), gain([-20, -15, -13][layer] - rms(ch))), (v) => Math.tanh(v * 1.4 + 0.1) - Math.tanh(0.1))
  return chain(warm, ['highpass', 30, 0.7], ['peak', 260, 0.8, 1], ['lowpass', [6000, 9000, 12000][layer], 0.6])
}

// -- Guitars and bass -------------------------------------------------------------------

/** A guitar loudspeaker: nothing below or far above, a thump, a scoop and a bite. */
const cabinet = (ch, top) => chain(ch, ['highpass', 85, 0.8], ['peak', 130, 1, 2], ['peak', 480, 0.8, -3], ['peak', 2600, 0.9, 4.5], ['lowpass', top, 0.75], ['lowpass', top * 1.15, 0.6])

const GRETSCH = Object.fromEntries('E F Gb G Ab A Bb B C Db D Eb'.toLowerCase().split(' ').flatMap((n) => [3, 4, 5, 6, 7].map((o) => [midi(`${n}${o}`, 5), `${n}${o}`])).filter(([m]) => m >= 40 && m <= 86))
const gretsch = async (m, strength, take) => starting(decode(await source(`gretsch:Samples/green/ord/twang_${GRETSCH[m]}_${strength}_rr${take + 1}.wav`), 7))

/** A valve amplifier just starting to break up: `push` in dB is how hard it is driven. */
function amplifier(ch, push, top) {
  // Tighter lows and brighter highs go in, as the front of a guitar amplifier does.
  const front = chain(ch, ['highpass', 110, 0.7], ['high', 1800, 0.7, 5])
  return cabinet(drive(scale(front, gain(push)), (v) => Math.tanh(v + 0.18) - Math.tanh(0.18)), top)
}

async function indie(m, layer, take) {
  const ch = tuned(await gretsch(m, ['mf', 'f'][layer], take), m, m)
  return amplifier(scale(ch, gain(-20 - rms(ch))), [1, 11][layer], [3600, 5600][layer])
}

/** Let a plucked string ring past the end of its recording: its steady middle goes round, dying away at the rate it did. */
function prolong(ch, [from, to], seconds) {
  const rate = Math.max(3, (rms(ch, 0.2, from) - rms(ch, 0.2, to - 0.2)) / (to - from - 0.2))
  const level = shape(ch, (t) => gain(rate * Math.max(0, t - from)))
  const round = loopable(level, [from, to], (to - from) * 0.45)
  const [a, b] = [Math.round(from * RATE), Math.round(to * RATE)]
  const long = each(round, (x) => Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => (i < b ? x[i] : x[a + ((i - a) % (b - a))])))
  return shape(long, (t) => gain(-rate * Math.max(0, t - from)))
}

const EMILY = Object.fromEntries('db2 e2 gb2 a2 c3 eb3 gb3 a3 c4 eb4 gb4 a4 c5 eb5 gb5 a5 c6 d6'.split(' ').map((n) => [midi(n, 5), n]))
async function crunch(m, layer) {
  const sides = []
  for (const take of [0, 1]) {
    // The first guitar stops at D5; the other takes over up there.
    const from = nearest(Object.keys(EMILY).map(Number), m)
    const raw = m <= 77
      ? tuned(starting(decode(await source(`emily:notes/${EMILY[from]}_${['mf', 'f'][layer]}_rr${take + 1}.wav`), 5)), from, m)
      : tuned(await gretsch(m, ['mf', 'f'][layer], take), m, m)
    const long = prolong(raw, [1.4, Math.min(2.9, raw[0].length / RATE - 1.1)], 8)
    const hot = scale(long, gain(-18 - rms(long)))
    // Two stages, like turning up both the gain and the volume.
    const first = drive(scale(chain(hot, ['highpass', 140, 0.7], ['peak', 750, 0.6, 5]), gain([14, 24][layer])), (v) => Math.tanh(v + 0.25) - Math.tanh(0.25))
    sides.push(cabinet(drive(scale(chain(first, ['highpass', 60, 0.7]), 1.5), Math.tanh), [4400, 5000][layer]))
  }
  // Two takes, one to each side, the way rhythm guitars are doubled on a record.
  return mix([sides[0], 1, 0, -0.55], [sides[1], 1, 0, 0.55])
}

/** Where a WAV file says its loop is, in seconds. */
function loopIn(file) {
  const b = readFileSync(file)
  const at = b.indexOf('smpl')
  return [b.readUInt32LE(at + 52) / RATE, (b.readUInt32LE(at + 56) + 1) / RATE]
}

/** Let a note that was cut short ring on: repeat its last steady stretch, dying away as fast as it did before and dulling as it goes. */
function ringOn(ch, [from, to], seconds) {
  const lost = (rms(ch, 0.35, Math.max(0.3, from - 0.9)) - rms(ch, 0.35, to - 0.4)) / Math.max(0.3, to - 0.4 - Math.max(0.3, from - 0.9))
  const rate = Math.max(5, Math.min(26, lost))
  const [a, b] = [Math.round(from * RATE), Math.round(to * RATE)]
  const long = each(ch, (x) => Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => (i < b ? x[i] : x[a + ((i - a) % (b - a))] * gain((-rate * (i - b)) / RATE))))
  const dull = filter(long, 'lowpass', 1600, 0.6)
  // From the bright note to the dull one, over the second that follows.
  return each(long, (x, k) => x.map((v, i) => {
    const t = Math.max(0, Math.min(1, (i - b * 0.8) / RATE))
    return v * (1 - t) + dull[k][i] * t
  }))
}

const MARTIN = { 40: '_E2', 43: '_G2', 46: 'Bb2', 49: 'Db3', 52: '_E3', 55: '_G3', 58: 'Bb3', 61: 'Db4', 64: '_E4', 68: 'Ab4', 71: '_B4', 74: '_D5', 77: '_F5', 80: 'Ab5', 83: '_B5' }
async function folk(m, layer) {
  const file = await source(`martin:Discord GM/Melodic/026-Acoustic Guitar (steel)/MartinGM2_${String(m).padStart(3, '0')}_${MARTIN[m]}_1.wav`)
  const whole = tuned(starting(ringOn(decode(file), loopIn(file), along([[40, 6.5], [64, 5], [83, 3]], m))), m, m)
  const body = chain(whole, ['highpass', 75, 0.7], ['peak', 200, 0.9, -3], ['high', 3200, 0.6, 4.5], ['high', 8000, 0.7, 4])
  if (layer) return body
  // It was only recorded at one strength. Fingers instead of a pick: a slower start and a little less of the top.
  const soft = along([[40, 1700], [64, 2400], [83, 3600]], m)
  return shape(chain(body, ['high', soft, 0.6, -5]), (t) => 1 - 0.3 * Math.exp(-t / 0.01))
}

const GROWLY = Object.fromEntries('db2 e2 gb2 a2 c3 eb3 gb3 a3 c4 eb4 gb4 a4 c5'.split(' ').map((n) => [midi(n, 5), n]))
async function bass(m, layer, take) {
  const ch = tuned(starting(decode(await source(`growly:sustain/${GROWLY[m]}_${['pp', 'p', 'f'][layer]}_rr${take + 1}.wav`), 6)), m, m, 0, { from: 0.25, seconds: 1.2 })
  // The usual studio treatment: evened out, a little valve colour, the clank turned down.
  const even = squash(scale(ch, gain(-16 - rms(ch))), -20, 3, 0.012, 0.18)
  const warm = drive(scale(even, gain([3, 6, 8][layer])), (v) => Math.tanh(v + 0.12) - Math.tanh(0.12))
  return chain(warm, ['highpass', 32, 0.7], ['low', 90, 0.7, 1.5], ['peak', 260, 0.9, -2], ['peak', 850, 0.8, 2], ['high', 3000, 0.7, -4], ['lowpass', [3200, 4200, 5200][layer], 0.7])
}

// -- Strings ------------------------------------------------------------------------------

const list = (names) => Object.fromEntries(names.split(' ').map((n) => [midi(n, 3), n]))
/** Which of the sections of the chamber orchestra play a note, and their files for soft and strong. */
const SECTIONS = [
  { notes: list('C1 E1 G1 B1 D2 F2 A2 C3 E3 G3 B3 D4 F4'), range: [0, 62], file: (n, l) => `Strings/Cello Section/susvib/susvib_${n}_v${[1, 3][l]}_1.wav` },
  { notes: list('C2 D2 E2 G2 B2 D3 F3 A3 C4 E4 G4 B4 D5'), range: [48, 74], file: (n, l) => `Strings/Viola Section/susvib/ViolaEns_susvib_${n}_v${l + 1}_1.wav` },
  { notes: list('G2 A2 B2 D3 F#3 A3 C4 E4 G4 B4 D5'), range: [57, 127], file: (n, l) => `Strings/Violin Section/susVib/VlnEns_susVib_${n}_v${l + 1}.wav` }
]

/** Hold a swelling note at one level: ride its volume, slowly, from the moment it has settled. */
function steady(ch, ride = 0.35) {
  const x = ch[0].map((v, i) => v * v + (ch[1] ?? ch[0])[i] ** 2)
  const n = Math.round(ride * RATE)
  const sum = new Float64Array(x.length + 1)
  for (let i = 0; i < x.length; i++) sum[i + 1] = sum[i] + x[i]
  const level = (i) => { const [a, b] = [Math.max(0, i - n), Math.min(x.length, i + n)]; return Math.sqrt((sum[b] - sum[a]) / (b - a)) + 1e-7 }
  const mid = Array.from({ length: 40 }, (_, k) => level(Math.round(x.length * (0.2 + 0.015 * k)))).sort((a, b) => a - b)[20]
  return each(ch, (c) => c.map((v, i) => v * Math.min(8, Math.max(0.12, (mid / level(i)) ** 0.9))))
}

/** Rewrite the end of a stretch so that jumping from `to` back to `from` can't be heard. */
function loopable(ch, [from, to], over = 0.9) {
  const [a, b, n] = [from, to, over].map((s) => Math.round(s * RATE))
  // What fades out and what fades in may be alike or not; the levels allow for either.
  let [same, x2, y2] = [0, 0, 0]
  for (const c of ch) for (let i = 0; i < n; i += 4) { const [p, q] = [c[b - n + i], c[a - n + i]]; same += p * q; x2 += p * p; y2 += q * q }
  const like = Math.max(-0.5, Math.min(1, same / Math.sqrt(x2 * y2)))
  return each(ch, (c) => {
    const y = c.slice(0, b + Math.round(0.1 * RATE))
    for (let i = 0; i < n; i++) {
      const t = 0.5 - 0.5 * Math.cos((Math.PI * i) / n)
      const g = 1 / Math.sqrt(t * t + (1 - t) ** 2 + 2 * like * t * (1 - t))
      y[b - n + i] = g * ((1 - t) * c[b - n + i] + t * c[a - n + i])
    }
    // A little more after the end, for players that count from a few milliseconds out.
    for (let i = b; i < y.length; i++) y[i] = c[a + i - b]
    return y
  })
}

export const STRING_LOOP = [1.2, 4.2]
async function strings(m, layer) {
  const parts = []
  for (const { notes, range, file } of SECTIONS) {
    if (m < range[0] || m > range[1]) continue
    const from = nearest(Object.keys(notes).map(Number), m)
    const raw = decode(await source(`vsco:${file(notes[from], layer)}`), 12)
    const inTune = tuned(raw, from, m, 0, { from: 1, seconds: 4, sway: true })
    // Soft notes swell from nothing. Come in where the bow has caught the string, so chords land on the beat.
    const settled = [...Array(20)].map((_, k) => rms(inTune, 0.15, 1 + k * 0.2)).sort((a, b) => a - b)[10]
    let start = 0
    while (start < 1.5 && rms(inTune, 0.03, start) < settled - 6) start += 0.01
    const even = steady(cut(inTune, start, start + 6))
    parts.push([scale(even, gain(-20 - rms(even, 3, 1)))])
  }
  const all = mix(...parts.map(([ch], i) => [ch, 1 / Math.sqrt(parts.length), i * 0.004]))
  const warm = chain(all, ['highpass', Math.min(120, hz(m) * 0.6), 0.7], ['high', 4500, 0.7, [-7, -2.5][layer]], ['lowpass', [6000, 11000][layer], 0.6])
  return shape(loopable(warm, STRING_LOOP), (t) => Math.min(1, t / 0.001) * Math.min(1, Math.sqrt(t / [0.045, 0.02][layer])))
}

// `seconds`: how long notes ring, by pitch. `q`: MP3 quality. `tilt`: dB per octave
// that notes above C5 are kept down, since theirs is mostly attack.
export const PITCHED = {
  'studio-piano': { make: grand, seconds: [[24, 6.5], [48, 5.5], [60, 4.6], [84, 2.8], [96, 1.8]], q: 3, tilt: 2 },
  'felt-piano': { make: felt, seconds: [[36, 6], [60, 5], [84, 3], [96, 2]], q: 4, tilt: 2 },
  rhodes: { make: rhodes, seconds: [[29, 6.5], [60, 5], [84, 3], [96, 1.4]], q: 3, tilt: 2 },
  'indie-guitar': { make: indie, seconds: [[40, 5], [64, 4], [85, 2.5]], q: 4, tilt: 1 },
  'crunch-guitar': { make: crunch, seconds: [[37, 7], [64, 6], [82, 4]], q: 4, tilt: 1 },
  'folk-guitar': { make: folk, seconds: [[40, 6], [64, 4.5], [83, 2.5]], q: 3, tilt: 1.5 },
  'studio-bass': { make: bass, seconds: [[25, 4.6], [60, 3.6]], q: 4, tilt: 0 },
  'chamber-strings': { make: strings, looped: true, q: 3, tilt: 0 }
}

/** One finished note, before its level is set. */
export async function pitched(id, m, layer, take) {
  const { make, seconds, looped } = PITCHED[id]
  const ch = await make(m, layer, take)
  return looped ? ch : ending(starting(ch, 28), along(seconds, m))
}
