import { biquad, Filter } from './biquad'

/** How loud the bottom, middle and top of a sound are, in dB against the whole. */
export interface Balance { low: number; mid: number; high: number }

const LOW = 200
const HIGH = 4000

/** Average levels below 200 Hz, up to 4 kHz, and above. */
export function tonalBalance(channels: Float32Array[], sampleRate: number): Balance {
  const sums = [0, 0, 0]
  const block = new Float32Array(4096)
  const part = new Float32Array(4096)
  for (const x of channels) {
    // Two of each in a row for a steep enough split.
    const bands = [
      [biquad('lowpass', LOW, sampleRate), biquad('lowpass', LOW, sampleRate)],
      [biquad('highpass', LOW, sampleRate), biquad('highpass', LOW, sampleRate), biquad('lowpass', HIGH, sampleRate), biquad('lowpass', HIGH, sampleRate)],
      [biquad('highpass', HIGH, sampleRate), biquad('highpass', HIGH, sampleRate)]
    ].map((list) => list.map((c) => new Filter(c)))
    // A third of a long song is plenty to know the average.
    const sparse = x.length > 60 * sampleRate
    for (let from = 0, k = 0; from < x.length; from += block.length, k++) {
      const turn = sparse ? k % 24 : 1
      if (turn > 8) continue
      const n = Math.min(block.length, x.length - from)
      block.set(x.subarray(from, from + n))
      bands.forEach((filters, b) => {
        part.set(block)
        for (const f of filters) f.run(part, n)
        // The first block after a jump only settles the filters.
        if (turn) for (let i = 0; i < n; i++) sums[b] += part[i] * part[i]
      })
    }
  }
  const total = sums[0] + sums[1] + sums[2]
  const [low, mid, high] = sums.map((s) => (total > 0 ? 10 * Math.log10(Math.max(s / total, 1e-9)) : 0))
  return { low, mid, high }
}

export interface ToneGap {
  band: keyof Balance
  /** dB more (or less) than the other song, once both are equally loud. */
  gap: number
  text: string
}

const WORDS: Record<keyof Balance, { name: string; more: string; less: string }> = {
  low: { name: 'lows', more: 'Turn the bass or kick down a little, or lower Low on them.', less: 'Turn the bass or kick up, or raise Low on the bass.' },
  mid: { name: 'middle', more: 'Lower Mid on the instruments that sit with your voice.', less: 'Bring your voice, guitars or keys up a little.' },
  high: { name: 'highs', more: 'Lower High on the hats or the voice, or use the de-esser.', less: 'Raise High on your voice, or turn the hats up.' }
}

/** How the tone of a mix differs from another song, in words. */
export function compareTone(mine: Balance, other: Balance): ToneGap[] {
  return (['low', 'mid', 'high'] as const).map((band) => {
    const gap = mine[band] - other[band]
    const size = Math.round(Math.abs(gap))
    const { name, more, less } = WORDS[band]
    const text = size < 2 ? `Your ${name} match the reference.`
      : `Your ${name} ${band === 'mid' ? 'is' : 'are'} ${size} dB ${gap > 0 ? 'stronger' : 'weaker'} than in the reference. ${gap > 0 ? more : less}`
    return { band, gap, text: band === 'mid' ? text.replace('middle match ', 'middle matches ') : text }
  })
}
