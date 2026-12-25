// How each drum of the studio kits is made. Three kits are recordings mixed
// from their microphones, one is built from recordings and synthesis together,
// and the trap kit is synthesis alone.

import { chain, convolve, cut, decode, drive, each, fade, filter, gain, mix, mono, onset, peak, random, RATE, resample, scale, shape, squash } from './dsp.mjs'
import { source } from './sources.mjs'

/**
 * How loud each drum is saved (hitLoudness): about the middle of what the older
 * kits have, so swapping kits doesn't upset a mix. Only the cowbell is well
 * below them, where it stops drowning out the snare.
 */
export const LOUDNESS = { kick: -11.5, snare: -12, clap: -14.5, hat: -16, openhat: -11.5, tom: -9, rim: -14.5, crash: -9.5, ride: -15, cowbell: -10 }

const TAU = 2 * Math.PI

// -- Handling recordings -----------------------------------------------------------------

/** Cut to `seconds`, dying away from `hold` on, and starting the moment the drum is hit. */
function trim(ch, seconds, hold = seconds * 0.5) {
  const began = cut(ch, onset(ch, 30, 0.3) - 0.0007, 1e6)
  const long = Math.min(seconds, began[0].length / RATE)
  return fade(cut(began, 0, long), 0.0003, Math.max(0.01, long - Math.min(hold, long * 0.8)))
}

/** Another microphone for the same hit, turned over if it would cancel out what is there. */
function alongside(a, b) {
  let same = 0
  for (let i = 0; i < Math.min(a[0].length, RATE * 0.12); i++) same += a[0][i] * b[0][i]
  return same < 0 ? scale(b, -1) : b
}

const pan = ([x], place) => [scale([x], Math.min(1, 1 - place))[0], scale([x], Math.min(1, 1 + place))[0]]

// -- Making sound from nothing -------------------------------------------------------------

/** A tone whose pitch and level are curves of time. */
function tone(seconds, freq, level, wave = Math.sin) {
  let at = 0
  return [Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => {
    const v = wave(at) * level(i / RATE)
    at += (TAU * freq(i / RATE)) / RATE
    return v
  })]
}
const noise = (seconds, seed, level = () => 1) => {
  const chance = random(seed)
  return [Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => (chance() * 2 - 1) * level(i / RATE))]
}
const dying = (tau) => (t) => Math.exp(-t / tau)
const square = (p) => (Math.sin(p) >= 0 ? 1 : -1)
const curve = (push, lean = 0) => (v) => Math.tanh(v * push + lean) - Math.tanh(lean)

/** The clangour of a cymbal: six square waves that fit no chord, as drum machines make it. */
function metal(seconds, freqs, level, seed) {
  const chance = random(seed)
  return mix(...freqs.map((f) => {
    let at = chance() * TAU
    return [[Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => { at += (TAU * f) / RATE; return square(at) * level(i / RATE) })], 1 / freqs.length]
  }))
}
const CLANG = [263, 400, 421, 474, 587, 845]

/** The eighties trick: a big room, shut off all at once. */
function gated(ch, seconds, amount, seed) {
  const room = [0, 1].map((k) => shape(chain(noise(seconds, seed + k), ['highpass', 350, 0.7], ['lowpass', 6500, 0.7]), (t) => Math.min(1, t / 0.006) * (1 - 0.35 * (t / seconds)) * Math.min(1, (seconds - t) / 0.03))[0])
  const wet = convolve(mono(ch), room)
  return mix([ch], [wet, (amount * peak(ch)) / peak(wet), 0.004])
}

// -- Studio Kit: DRSKit, a hand-made wooden kit with a microphone on everything ----------------

const DRS = { room: [0, 1], hat: 2, kickOut: 3, kickIn: 4, over: [5, 6], ride: 7, under: 8, snare: 9, tom: 11 }
async function drs(name, number) {
  const all = decode(await source(`drskit:DRSKit/${name}/samples/${number}-${name}.wav`), 6)
  return (mic) => (Array.isArray(mic) ? mic.map((i) => all[i]) : [all[mic]])
}

const studio = {
  async kick(layer, take) {
    const mic = await drs('Kdrum_with_contact', [[6, 7], [14, 15], [25, 26]][layer][take])
    const both = mix([mic(DRS.kickIn), 1], [alongside(mic(DRS.kickIn), mic(DRS.kickOut)), 0.9])
    // Tuned down a little, the box taken out and the beater brought up: a kick for songs, not for jazz.
    const eq = chain(resample(both, 0.84), ['highpass', 32, 0.7], ['peak', 58, 1, 5], ['peak', 170, 0.9, -5], ['peak', 330, 0.8, -6], ['peak', 3800, 0.7, [6, 10, 14][layer]], ['lowpass', 9500, 0.7])
    return trim(drive(scale(eq, 1.1 / peak(eq)), curve([1, 1.6, 2.2][layer])), 0.42, 0.13)
  },
  async snare(layer, take) {
    const mic = await drs('Snare', [[5, 6], [12, 13, 14], [26, 27, 28]][layer][take])
    const top = mic(DRS.snare)
    const close = mix([top, 1], [alongside(top, mic(DRS.under)), 0.55])
    const eq = chain(close, ['highpass', 130, 0.7], ['peak', 195, 1.2, -4], ['peak', 480, 1, -4], ['high', 1800, 0.6, [5, 8, 10][layer]], ['peak', 5200, 0.8, 3])
    const both = mix([eq, 1 / peak(eq)], [filter(mic(DRS.over), 'highpass', 400), 0.3 / peak(mic(DRS.over))])
    return trim(drive(both, curve([1, 1.3, 1.7][layer])), 0.42, 0.14)
  },
  async hat(layer, take) {
    const mic = await drs('Hihat_closed', [[6, 7, 8], [12, 13, 14], [20, 21, 22]][layer][take])
    return trim(chain(mic(DRS.hat), ['highpass', 420, 0.7], ['high', 7000, 0.7, [-5, -1, 2][layer]]), 0.2, 0.05)
  },
  async openhat(layer, take) {
    const mic = await drs('Hihat_open', [[7, 8], [13, 14]][layer][take])
    return trim(chain(mic(DRS.hat), ['highpass', 380, 0.7], ['high', 6000, 0.7, [0, 3][layer]]), 0.8, 0.2)
  },
  async tom(layer) {
    const mic = await drs('Tom2', [8, 20][layer])
    const close = chain(mic(DRS.tom), ['highpass', 45, 0.7], ['peak', 85, 1, 3], ['peak', 380, 0.9, -6], ['high', 3500, 0.7, 5])
    return trim(mix([close, 1], [filter(mic(DRS.over), 'highpass', 200), 0.45]), 0.75, 0.2)
  },
  async rim(layer) {
    const mic = await drs('Snare_rim', [8, 16][layer])
    return trim(chain(mix([mic(DRS.snare), 1], [alongside(mic(DRS.snare), mono(mic(DRS.over))), 0.4]), ['highpass', 220, 0.7], ['peak', 1700, 1, 3]), 0.2, 0.06)
  },
  async crash(layer) {
    const mic = await drs('Crash_right_shank', [6, 10][layer])
    return trim(chain(mix([mic(DRS.over), 1], [mic(DRS.room), 0.5]), ['highpass', 450, 0.7], ['high', 6000, 0.7, 3]), 1.9, 0.35)
  },
  async ride(layer, take) {
    const mic = await drs('Ride_tip', [[9, 10], [14, 15]][layer][take])
    return trim(chain(mix([mic(DRS.ride), 1], [mono(mic(DRS.over)), 0.6]), ['highpass', 320, 0.7], ['high', 5000, 0.7, 2]), 1.1, 0.25)
  },
  clap: (_, take) => handclaps(take, 0.3),
  cowbell: (layer) => bell(layer, 0.35)
}

/** Three people clapping close by, never quite together. */
async function handclaps(take, seconds) {
  const claps = []
  for (const [i, n] of [[2, 3, 4], [3, 4, 2]][take].entries()) {
    const one = trim(decode(await source(`vcsl:Idiophones/Struck Idiophones/Claps/SoloClap_vl${n}.wav`)), seconds, 0.05)
    claps.push([pan(mono(resample(one, [1, 1.06, 0.94][i])), [0, -0.5, 0.5][i]), 0.7 / peak(one), [0, 0.007, 0.013][i]])
  }
  return trim(drive(chain(mix(...claps), ['highpass', 350, 0.7], ['high', 2500, 0.7, 4]), curve(2)), seconds, 0.08)
}

const bell = async (layer, seconds) =>
  trim(chain(decode(await source(`virtuosity:Samples/perc/close/cowbell/Cowbell1_Normal_v${layer + 2}_rr1_Close.wav`)), ['highpass', 250, 0.7]), seconds, 0.08)

// -- Garage Kit: Big Rusty Drums, a cheap old kit in a live room ------------------------------------

const rusty = async (path, layer, take) => decode(await source(`rusty:Samples/${path}_vl${layer}_rr${take + 1}.flac`), 5)
/** The room, pressed flat so its ring comes forward, and a little torn at the edges. */
const roomy = (ch, push) => drive(squash(scale(ch, gain(-10) / peak(ch)), -28, 5, 0.004, 0.16), curve(push))

const garage = {
  async kick(layer, take) {
    const v = [4, 8, 12][layer]
    const close = await rusty('kick_24/kick/kick/k', v, take)
    const snares = await rusty('kick_24/kick/sn/k', v, take)
    const room = await rusty('kick_24/kick/oh/k', v, take)
    const eq = chain(mix([close, 1 / peak(close)], [alongside(close, snares), 0.3 / peak(snares)]), ['highpass', 34, 0.7], ['peak', 75, 1, 3], ['peak', 280, 0.8, -4], ['peak', 2600, 0.7, [4, 9, 13][layer]])
    return mono(trim(drive(mix([eq, 1 / peak(eq)], [roomy(room, 3), 0.4]), curve([1.1, 1.6, 2][layer])), 0.5, 0.16))
  },
  async snare(layer, take) {
    const v = [3, 6, 9][layer]
    const top = await rusty('snare_14/center/top/sn_center', v, take)
    const under = await rusty('snare_14/center/btm/sn_center', v, take)
    const room = await rusty('snare_14/center/oh/sn_center', v, take)
    const close = chain(mix([top, 1 / peak(top)], [alongside(top, under), 0.85 / peak(under)]), ['highpass', 120, 0.7], ['peak', 420, 0.9, -3], ['high', 3500, 0.7, [3, 7, 10][layer]])
    return trim(drive(mix([close, 0.8 / peak(close)], [roomy(room, 4), 0.75]), curve(1.3)), 0.5, 0.18)
  },
  async hat(layer, take) {
    const v = [2, 4, 7][layer]
    const close = await rusty('hihat_14/tc/cl/ht_tc', v, take)
    const room = mono(await rusty('hihat_14/tc/oh/ht_tc', v, take))
    const both = mix([close, 1 / peak(close)], [room, 0.6 / peak(room)])
    return trim(chain(both, ['highpass', 500, 0.7], ['high', 6500, 0.7, [-6, -2, 1][layer]]), 0.22, 0.06)
  },
  async openhat(layer, take) {
    const room = await rusty('hihat_14/open/oh/ht_open', [2, 5][layer], take)
    return trim(chain(mono(room), ['highpass', 400, 0.7]), 0.9, 0.3)
  },
  async tom(layer) {
    const close = await rusty('tom_15/center/cl/t15', [3, 6][layer], 0)
    const room = await rusty('tom_15/center/oh/t15', [3, 6][layer], 0)
    return trim(mix([chain(close, ['peak', 400, 0.9, -5], ['high', 3000, 0.7, 5]), 1 / peak(close)], [roomy(room, 3), 0.7]), 0.8, 0.25)
  },
  async rim(layer) {
    const top = await rusty('snare_14/sidestick/top/sn_ss', [2, 4][layer], 0)
    const room = mono(await rusty('snare_14/sidestick/oh/sn_ss', [2, 4][layer], 0))
    return trim(chain(mix([top, 1 / peak(top)], [room, 0.6 / peak(room)]), ['highpass', 200, 0.7]), 0.26, 0.07)
  },
  crash: async (layer) => trim(filter(await rusty('crash_17/cr/oh/cr', [2, 5][layer], 0), 'highpass', 200), 2, 0.4),
  ride: async (layer, take) => trim(filter(mono(await rusty('ride_22/rd/oh/rd', [4, 8][layer], take)), 'highpass', 250), 1.2, 0.3),
  clap: async (_, take) => trim(chain(decode(await source(`vcsl:Idiophones/Struck Idiophones/Claps/Clap_rr${[1, 3][take]}.wav`)), ['highpass', 250, 0.7]), 0.42, 0.12),
  cowbell: async (layer) => trim(filter(decode(await source(`vcsl:Idiophones/Struck Idiophones/Cowbells/Cowbell2_Normal_v${layer + 2}_rr1_Mid.wav`)), 'highpass', 200), 0.45, 0.12)
}

// -- Dusty Kit: the worn-out microphone of Virtuosity Drums, through an old sampler ---------------------

/** What a twelve-bit sampler of the eighties does to a drum: fewer steps, fewer samples, and a soft top. */
function dusty(ch, top, slow = 0.92) {
  const low = filter(resample(mono(ch), slow), 'lowpass', 11000, 0.7)
  const hot = scale(low, 0.9 / peak(low))
  const each12 = each(hot, (x) => {
    let [held, clock] = [0, 1]
    return x.map((v) => {
      clock += 26040 / RATE
      if (clock >= 1) { clock -= 1; held = Math.round(v * 2047) / 2047 }
      return held
    })
  })
  return chain(drive(each12, curve(1.6, 0.1)), ['highpass', 38, 0.7], ['lowpass', top, 0.6], ['lowpass', top * 1.3, 0.6])
}
const worn = async (name) => decode(await source(`virtuosity:Samples/lofi/${name}.flac`), 5)

const lofi = {
  kick: async (layer, take) => trim(chain(dusty(await worn(`kick/lofi_kick_snoff_vl${[2, 4][layer]}_rr${take + 1}`), [1500, 2600][layer], 0.88), ['peak', 70, 0.9, 9], ['peak', 400, 0.7, -5]), 0.45, 0.14),
  snare: async (layer, take) => trim(chain(dusty(await worn(`snare/lofi_snare_center_vl${[[8, 9], [18, 19], [30, 31]][layer][take]}`), [2800, 4200, 6400][layer]), ['peak', 190, 1, 3]), 0.36, 0.12),
  hat: async (layer, take) => trim(chain(dusty(await worn(`hh/lofi_hh_closed_vl${[1, 2, 4][layer]}_rr${take + 1}`), [5200, 6200, 7600][layer], 1), ['highpass', 900, 0.7]), 0.16, 0.05),
  openhat: async (layer, take) => trim(chain(dusty(await worn(`hh/lofi_hh_open_vl${[2, 4][layer]}_rr${take + 1}`), [5600, 7000][layer], 1), ['highpass', 700, 0.7]), 0.6, 0.18),
  tom: async (layer) => trim(chain(dusty(await worn(`ltom/lofi_ltom_center_vl${[5, 12][layer]}`), [2200, 3200][layer], 0.9), ['peak', 90, 0.9, 6]), 0.6, 0.2),
  rim: async (layer) => trim(chain(dusty(await worn(`snare/lofi_snare_crossstick_vl${[6, 13][layer]}`), [3800, 5000][layer]), ['highpass', 180, 0.7]), 0.2, 0.06),
  crash: async () => trim(dusty(await worn('crash/lofi_crash_crash_vl2_rr1'), 6000, 1), 1.6, 0.35),
  ride: async (layer, take) => trim(chain(dusty(await worn(`ride/lofi_ride_ride_vl${[1, 3][layer]}_rr${take + 1}`), [5200, 6500][layer], 1), ['highpass', 500, 0.7]), 0.9, 0.25),
  clap: async (_, take) => trim(dusty(await handclaps(take, 0.3), 4800), 0.28, 0.08),
  cowbell: async (layer) => trim(dusty(await bell(layer, 0.4), 3800), 0.3, 0.08)
}

// -- Trap Kit ----------------------------------------------------------------------------------------

/** A drum that drops: from `high` to `low` Hz within a few milliseconds, then holds. */
const drop = (high, low, tau) => (t) => low + (high - low) * Math.exp(-t / tau)

const trap = {
  kick(layer) {
    const body = tone(0.5, (t) => drop([190, 260][layer], 49, 0.017)(t) + 90 * Math.exp(-t / 0.004), (t) => Math.min(1, t / 0.0008) * Math.exp(-t / 0.13))
    const click = chain(noise(0.02, 11, dying(0.0022)), ['highpass', 2200, 0.7])
    return trim(chain(drive(mix([body, 1], [click, [0.08, 0.3][layer]]), curve([1.3, 2.4][layer], 0.06)), ['highpass', 26, 0.7], ['lowpass', [3500, 11000][layer], 0.7]), 0.42, 0.14)
  },
  snare(layer, take) {
    const seed = 100 + take * 7
    const pitch = 1 + take * 0.008
    const drum = mix([tone(0.2, drop(330 * pitch, 188 * pitch, 0.012), dying(0.05)), 0.8], [tone(0.15, drop(520 * pitch, 332 * pitch, 0.01), dying(0.03)), 0.45])
    const wires = chain(noise(0.26, seed, (t) => 0.75 * Math.exp(-t / 0.055) + 0.25 * Math.exp(-t / 0.11)), ['highpass', 1500, 0.8], ['peak', 5200, 0.7, 4], ['lowpass', [7500, 14500][layer], 0.7])
    const snap = chain(noise(0.012, seed + 1, dying(0.0018)), ['highpass', 3000, 0.7])
    return trim(drive(mix([drum, 0.75], [wires, [0.55, 0.85][layer]], [snap, [0.2, 0.7][layer]]), curve([1.2, 2][layer])), 0.24, 0.09)
  },
  clap(layer, take) {
    const seed = 300 + take * 31 + layer * 5
    // Hands that land one after another, then the room.
    const hands = (k, at) => chain(noise(0.4, seed + k, (t) => {
      let v = 0
      for (const [i, s] of at.entries()) if (t >= s) v = Math.max(v, (i === at.length - 1 ? 1 : 0.8) * Math.exp(-(t - s) / (i === at.length - 1 ? 0.045 : 0.0045)))
      return v
    }), ['bandpass', [1050, 1500, 2400][k], 1.1], ['highpass', 600, 0.7])
    const air = (k) => chain(noise(0.4, seed + 10 + k, (t) => 0.35 * Math.min(1, t / 0.02) * Math.exp(-t / 0.075)), ['highpass', 3200, 0.7], ['lowpass', [8000, 14000][layer], 0.7])
    return trim(drive(mix([hands(0, [0, 0.011, 0.021, 0.031]), 2.2], [hands(1, [0, 0.009, 0.02, 0.029]), 1.6, 0, -0.6], [hands(2, [0, 0.012, 0.023, 0.034]), [0.9, 1.7][layer], 0, 0.6], [[air(0)[0], air(1)[0]], [0.35, 0.8][layer]]), curve(1.5)), 0.32, 0.1)
  },
  hat(layer, take) {
    const seed = 500 + take * 13
    const tight = dying([0.016, 0.022][layer] * (1 + take * 0.06))
    const clang = metal(0.12, CLANG.map((f) => f * 1.9 * (1 + take * 0.006)), tight, seed)
    return trim(chain(mix([clang, 1], [noise(0.12, seed + 1, tight), [0.35, 0.5][layer]]), ['highpass', 7200, 0.9], ['highpass', 6000, 0.7], ['peak', 8800, 0.8, [3, 5][layer]], ['lowpass', [10500, 14500][layer], 0.7]), 0.12, 0.035)
  },
  openhat(_, take) {
    const level = (t) => Math.exp(-t / 0.16)
    const clang = metal(0.6, CLANG.map((f) => f * 1.9 * (1 + take * 0.005)), level, 530 + take)
    return trim(chain(mix([clang, 1], [noise(0.6, 540 + take, level), 0.45]), ['highpass', 6800, 0.9], ['highpass', 5000, 0.7], ['peak', 8800, 0.8, 4], ['lowpass', 14500, 0.7]), 0.42, 0.16)
  },
  tom: () => trim(drive(mix([tone(0.6, drop(175, 92, 0.03), dying(0.17))], [chain(noise(0.03, 41, dying(0.004)), ['lowpass', 4000, 0.7]), 0.3]), curve(1.6)), 0.5, 0.18),
  rim(layer) {
    const stick = mix([tone(0.08, () => 1720, dying(0.0065)), 1], [tone(0.08, () => 455, dying(0.011)), 0.8], [chain(noise(0.01, 61, dying(0.0012)), ['highpass', 2500, 0.7]), [0.2, 0.7][layer]])
    return trim(drive(stick, curve([1.4, 2.4][layer])), 0.09, 0.03)
  },
  crash() {
    const side = (k) => chain(mix([metal(2, CLANG.map((f) => f * (1.55 + k * 0.03)), dying(0.55), 70 + k), 1], [noise(2, 80 + k, (t) => 0.8 * Math.exp(-t / 0.42)), 0.55]), ['highpass', 2600, 0.7], ['peak', 7500, 0.6, 3])[0]
    return trim([side(0), side(1)], 1.8, 0.4)
  },
  ride(layer) {
    const ping = metal(1.2, [523, 788, 1187, 1742, 2391, 3119], (t) => 0.6 * Math.exp(-t / 0.05) + 0.4 * Math.exp(-t / 0.4), 90)
    return trim(chain(mix([ping, 1], [noise(1.2, 91, dying(0.12)), 0.12]), ['highpass', [2600, 2000][layer], 0.7], ['high', 9000, 0.7, [-8, -2][layer]]), 0.95, 0.3)
  },
  cowbell(layer) {
    const level = (t) => 0.55 * Math.exp(-t / 0.018) + 0.45 * Math.exp(-t / 0.11)
    const both = mix([tone(0.4, () => 562, level, square), 1], [tone(0.4, () => 845, level, square), 1])
    return trim(drive(chain(both, ['bandpass', 1100, 0.7]), curve([1, 2.2][layer])), 0.34, 0.12)
  }
}

// -- Pop Kit -------------------------------------------------------------------------------------------

const pop = {
  async kick(layer, take) {
    const real = await rusty('kick_24/kick/sn/k', [9, 13][layer], take)
    const beater = trim(chain(real, ['highpass', 1300, 0.8], ['peak', 3800, 0.8, 5]), 0.07, 0.015)
    const body = tone(0.42, (t) => drop(230, 56, 0.021)(t), (t) => Math.min(1, t / 0.0006) * (0.55 * Math.exp(-t / 0.05) + 0.45 * Math.exp(-t / 0.14)))
    const hit = drive(mix([body, 1], [beater, [0.18, 0.5][layer] / peak(beater)]), curve([1.4, 2.2][layer]))
    return trim(chain(hit, ['highpass', 30, 0.7], ['peak', 300, 0.8, -4], ['peak', 110, 1, 2]), 0.34, 0.1)
  },
  async snare(layer, take) {
    const real = await rusty('snare_14/center/top/sn_center', [4, 6, 9][layer], take)
    const under = await rusty('snare_14/center/btm/sn_center', [4, 6, 9][layer], take)
    const crowd = decode(await source(`vcsl:Idiophones/Struck Idiophones/Claps/Clap_rr${[2, 3][take]}.wav`))
    const drum = trim(chain(mix([real, 1 / peak(real)], [alongside(real, under), 1 / peak(under)]), ['highpass', 130, 0.7], ['peak', 215, 1, 4], ['peak', 700, 0.8, -5], ['high', 4200, 0.7, [4, 8, 12][layer]]), 0.25, 0.07)
    const claps = trim(filter(crowd, 'highpass', 700), 0.2, 0.05)
    const both = mix([drum, 1 / peak(drum)], [claps, [0.3, 0.5, 0.65][layer] / peak(claps), 0.002])
    return trim(drive(gated(both, 0.17, [0.2, 0.3, 0.36][layer], 700 + take * 2), curve(1.4)), 0.3, 0.2)
  },
  async clap(layer, take) {
    const crowd = async (n) => trim(filter(decode(await source(`vcsl:Idiophones/Struck Idiophones/Claps/Clap_rr${n}.wav`)), 'highpass', 500), 0.25, 0.07)
    const [a, b] = [mono(await crowd([1, 2][take])), mono(await crowd([4, 6][take]))]
    const wide = chain(mix([a, 1 / peak(a), 0, -0.75], [b, 1 / peak(b), 0.006, 0.75]), ['peak', 1500, 0.7, 3], ['lowpass', [6500, 15000][layer], 0.7])
    return trim(gated(wide, 0.16, 0.3, 720 + take * 2), 0.3, 0.19)
  },
  async hat(layer, take) {
    const close = await rusty('hihat_14/tc/cl/ht_tc', [4, 7][layer], take)
    return shape(trim(chain(close, ['highpass', 3800, 0.8], ['peak', 7500, 0.7, [0, 4][layer]], ['lowpass', [9500, 14500][layer], 0.7]), 0.18, 0.05), dying(0.09))
  },
  async openhat(_, take) {
    const close = await rusty('hihat_14/open/cl/ht_open', 4, take)
    return trim(chain(close, ['highpass', 3200, 0.8], ['high', 9000, 0.7, 3]), 0.42, 0.3)
  },
  async tom(layer) {
    const real = trim(await rusty('tom_15/center/cl/t15', [3, 6][layer], 0), 0.35, 0.08)
    const body = tone(0.45, drop(210, 98, 0.035), dying(0.13))
    return trim(gated(drive(mix([body, 1], [chain(real, ['highpass', 160, 0.7], ['high', 3000, 0.7, 6]), [0.35, 0.6][layer] / peak(real)]), curve(1.5)), 0.22, 0.28, 740), 0.48, 0.28)
  },
  rim: async (layer) => trim(gated(chain(await rusty('snare_14/sidestick/top/sn_ss', [2, 4][layer], 0), ['highpass', 350, 0.7], ['high', 4000, 0.7, 4]), 0.09, 0.2, 750), 0.18, 0.1),
  crash: async () => trim(chain(await rusty('crash_17/cr/oh/cr', 4, 1), ['highpass', 450, 0.7], ['high', 7000, 0.7, 4]), 1.8, 0.4),
  ride: async (layer) => trim(chain(mono(await rusty('ride_22/rd/oh/rd', [5, 9][layer], 0)), ['highpass', 900, 0.7], ['high', 7000, 0.7, 3]), 0.95, 0.25),
  cowbell: async (layer) => trim(chain(await bell(layer, 0.35), ['peak', 1800, 0.8, 5], ['highpass', 400, 0.7]), 0.28, 0.08)
}

const KITS = { 'kit-studio': studio, 'kit-garage': garage, 'kit-lofi': lofi, 'kit-trap': trap, 'kit-pop': pop }

/** One hit: a kit's drum, how hard (0 softest) and which take. */
export const hit = async (kit, sound, layer, take) => KITS[kit][sound](layer, take)
