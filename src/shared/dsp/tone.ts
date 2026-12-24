// How the sound of a mix is shared out between low, middle and high.

/** In-place radix-2 FFT. */
export function fft(re: Float64Array, im: Float64Array) {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      ;[re[i], re[j]] = [re[j], re[i]]
      ;[im[i], im[j]] = [im[j], im[i]]
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const a = (-2 * Math.PI) / len
    const [wr, wi] = [Math.cos(a), Math.sin(a)]
    for (let i = 0; i < n; i += len) {
      let [cr, ci] = [1, 0]
      for (let j = i; j < i + len / 2; j++) {
        const k = j + len / 2
        const xr = re[k] * cr - im[k] * ci
        const xi = re[k] * ci + im[k] * cr
        re[k] = re[j] - xr
        im[k] = im[j] - xi
        re[j] += xr
        im[j] += xi
        ;[cr, ci] = [cr * wr - ci * wi, cr * wi + ci * wr]
      }
    }
  }
}

const SIZE = 8192

/** Average power per FFT bin, over both channels. */
export function spectrum(channels: Float32Array[], sampleRate: number): { power: Float64Array; hz: number } {
  const power = new Float64Array(SIZE / 2)
  const hann = Float64Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SIZE))
  const length = channels[0]?.length ?? 0
  // A look every half second is plenty for an average.
  const hop = Math.max(SIZE, Math.floor(sampleRate / 2))
  const [l, r] = [channels[0], channels[1] ?? channels[0]]
  const im = new Float64Array(SIZE)
  for (let at = 0; at + SIZE <= length; at += hop) {
    // Left and right go in together as one complex signal, and their powers come out summed.
    const re = Float64Array.from(hann, (w, i) => w * l[at + i])
    for (let i = 0; i < SIZE; i++) im[i] = hann[i] * r[at + i]
    fft(re, im)
    for (let k = 1; k < SIZE / 2; k++) power[k] += (re[k] ** 2 + im[k] ** 2 + re[SIZE - k] ** 2 + im[SIZE - k] ** 2) / 2
  }
  return { power, hz: sampleRate / SIZE }
}

/**
 * The average spectrum of 60 years of number one singles: level (dB) by
 * frequency, read from figure 1 of Pestana, Ma, Reiss, Barbosa and Black,
 * "Spectral characteristics of popular commercial recordings 1950-2010",
 * AES 135, 2013.
 */
const TYPICAL: [hz: number, db: number][] = [
  [20, -60], [40, -50], [60, -35], [80, -33], [100, -33], [200, -38], [500, -44], [1000, -49], [2000, -54], [4000, -59], [8000, -69], [12000, -77], [16000, -88], [20000, -95]
]

export function typicalAt(hz: number): number {
  const i = Math.max(1, TYPICAL.findIndex(([f]) => f >= hz))
  const [a, b] = [TYPICAL[i - 1], TYPICAL[i]]
  return a[1] + ((b[1] - a[1]) * Math.log(hz / a[0])) / Math.log(b[0] / a[0])
}

export const BANDS = { low: [40, 250], mid: [250, 4000], high: [4000, 16000] } as const

export interface Balance {
  /** Low and high against the middle, in dB more (or less) than a typical released song. */
  low: number
  high: number
}

/** Null for silence. */
export function toneBalance(channels: Float32Array[], sampleRate: number): Balance | null {
  const { power, hz } = spectrum(channels, sampleRate)
  const share = ([from, to]: readonly [number, number], at: (k: number) => number) => {
    let sum = 0
    for (let k = Math.ceil(from / hz); k * hz < Math.min(to, sampleRate / 2.2); k++) sum += at(k)
    return 10 * Math.log10(sum + 1e-20)
  }
  const mine = (k: number) => power[k]
  const usual = (k: number) => 10 ** (typicalAt(k * hz) / 10)
  const mid = share(BANDS.mid, mine) - share(BANDS.mid, usual)
  if (!power.some((p) => p > 1e-6)) return null
  return { low: share(BANDS.low, mine) - share(BANDS.low, usual) - mid, high: share(BANDS.high, mine) - share(BANDS.high, usual) - mid }
}

/** How much quieter the mix gets when both speakers become one, dB. 0 for a mono mix, about 3 for a very wide one, more when sides cancel. */
export function monoLoss(channels: Float32Array[]): number {
  if (channels.length < 2) return 0
  let [both, sides] = [0, 0]
  const [l, r] = channels
  for (let i = 0; i < l.length; i++) {
    const m = (l[i] + r[i]) / 2
    both += 2 * m * m
    sides += l[i] * l[i] + r[i] * r[i]
  }
  return sides > 1e-9 ? -10 * Math.log10(Math.max(1e-6, both / sides)) : 0
}
