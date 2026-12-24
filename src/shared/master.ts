import { tonalBalance, type Balance } from './dsp/balance'
import { Limiter } from './dsp/limiter'
import { NO_POLISH, Polisher, type Polish } from './dsp/polish'
import { LoudnessMeter, measureLoudness, type Loudness } from './loudness'
import { clamp, num } from './song'

/** How the finished mix is brought up to release level. Saved with the song. */
export interface MasterSettings {
  /** LUFS. Spotify, YouTube and others play at -14. */
  target: number
  /** Highest true peak, dBTP. */
  ceiling: number
}

export const DEFAULT_MASTER: MasterSettings = { target: -14, ceiling: -1 }

export function normalizeMaster(raw: unknown): MasterSettings {
  const r = (raw ?? {}) as Record<string, unknown>
  return { target: clamp(num(r.target, -14), -24, -6), ceiling: clamp(num(r.ceiling, -1), -6, 0) }
}

/** What mastering did to a mix. */
export interface MasterReport {
  before: Loudness
  after: Loudness
  /** Tone, glue and gain that were used, so live playback can do the same. */
  polish: Polish
  /** How far the limiter pressed down the single highest peak, dB. */
  limited: number
  /** How far it pressed down the loud moments in general, dB. */
  strain: number
  /** Most the glue compressor held back, dB. */
  glued: number
  /** Most single hits were held back before that, dB. */
  held: number
  /** The mix was too peaky to get all the way to the target. */
  short: boolean
  balance: Balance
}

/** More limiting than this does audible harm, so mastering stops there. */
const MOST_STRAIN = 12
const AUDIBLE_STRAIN = 6
/** How far under the ceiling the limiter aims, dB. */
export const MARGIN = 0.35
/** How far single hits may stand above the song's own loudness, dB. */
const HITS_ROOM = 6

/** Correct the tone only when it is far from anything on the radio, and then only partly. */
export function toneFix({ low, mid, high }: Balance): { low: number; high: number } {
  const past = (v: number, min: number, max: number) => {
    const off = v > max ? v - max : v < min ? v - min : 0
    return Math.abs(off) < 1 ? 0 : clamp(-off * 0.75, -4, 3)
  }
  // Next to nothing up there means there is nothing to bring out but hiss.
  return { low: past(low - mid, -12, 8), high: high - mid < -40 ? 0 : past(high - mid, -24, -5) }
}

/** Run the limiter over a mix with this much gain. Listens only, unless `write` is set. */
function limit(x: Float32Array[], sampleRate: number, gain: number, ceiling: number, write: boolean, onProgress?: (done: number) => void) {
  const block = Math.round(sampleRate / 10)
  const limiter = new Limiter(sampleRate, x.length)
  limiter.set(ceiling)
  const louder = new Polisher(sampleRate, x.length)
  louder.set({ ...NO_POLISH, gain }, true)
  const meter = new LoudnessMeter(sampleRate, 2)
  const parts = x.map(() => new Float32Array(block))
  const cuts: number[] = []
  const n = x[0].length
  const { delay } = limiter
  let skip = delay
  for (let from = 0, to = 0; from < n + delay; from += block) {
    parts.forEach((p, c) => {
      p.fill(0)
      if (from < n) p.set(x[c].subarray(from, Math.min(n, from + block)))
    })
    louder.process(parts)
    limiter.process(parts)
    cuts.push(limiter.deepest)
    limiter.deepest = 0
    // The limiter's own delay is cut off the front, so nothing moves.
    const start = Math.min(skip, block)
    skip -= start
    const count = Math.min(block - start, n - to)
    if (count <= 0) continue
    const heard = parts.map((p) => p.subarray(start, start + count))
    meter.push(heard.length === 1 ? [heard[0], heard[0]] : heard)
    if (write) heard.forEach((p, c) => x[c].set(p, to))
    to += count
    if (from % (block * 100) === 0) onProgress?.(from / n)
  }
  const sorted = [...cuts].sort((a, b) => a - b)
  return { loud: meter.integrated(), limited: sorted.at(-1) ?? 0, strain: sorted[Math.floor((sorted.length - 1) * 0.97)] ?? 0 }
}

/**
 * Bring a mix to release level, in place: a touch of tone and glue where it
 * needs them, then exactly enough gain into a limiter that never lets the
 * true peak past the ceiling.
 */
export function masterMix(x: Float32Array[], sampleRate: number, settings: MasterSettings, onProgress: (done: number) => void = () => {}): MasterReport {
  const before = measureLoudness(x, sampleRate)
  const balance = tonalBalance(x, sampleRate)
  const nothing: MasterReport = { before, after: before, polish: NO_POLISH, limited: 0, strain: 0, glued: 0, held: 0, short: false, balance }
  if (!Number.isFinite(before.integrated)) return nothing
  onProgress(0.15)

  // Glue only helps when there is movement to hold together.
  const spiky = before.truePeak - before.integrated
  const polish: Polish = {
    ...toneFix(balance), glue: spiky > 11 ? before.shortTermMax - 4 : null,
    // Hits that stand further out than this would all land on the limiter.
    hits: spiky > settings.ceiling - settings.target + 2 ? before.integrated + HITS_ROOM : null, gain: 0
  }
  const polisher = new Polisher(sampleRate, x.length)
  polisher.set(polish, true)
  const n = x[0].length
  for (let from = 0; from < n; from += 65536) polisher.process(x.map((c) => c.subarray(from, from + 65536)))
  onProgress(0.25)

  // Limiting takes some loudness away again, so home in on the right gain.
  // Aim a little low: no two meters agree on peaks between samples, and formats round.
  const ceiling = settings.ceiling - MARGIN
  let gain = settings.target - before.integrated
  let last: { gain: number; loud: number } | null = null
  let short = false
  for (let i = 0; i < 7; i++) {
    const r = limit(x, sampleRate, gain, ceiling, false)
    onProgress(0.25 + 0.08 * (i + 1))
    if (r.strain > MOST_STRAIN + 0.3) {
      short = true
      gain -= r.strain - MOST_STRAIN
      last = null
      continue
    }
    const off = settings.target - r.loud
    if (short || Math.abs(off) < 0.04) break
    const slope: number = last && gain !== last.gain ? clamp((r.loud - last.loud) / (gain - last.gain), 0.25, 1.2) : 1
    last = { gain, loud: r.loud }
    gain += clamp(off / slope, -12, 12)
  }
  const { limited, strain } = limit(x, sampleRate, gain, ceiling, true, (d) => onProgress(0.82 + 0.1 * d))
  let after = measureLoudness(x, sampleRate)
  const over = after.truePeak - settings.ceiling
  if (over > 0) {
    for (const c of x) for (let i = 0; i < c.length; i++) c[i] *= 10 ** (-(over + 0.01) / 20)
    after = { ...after, integrated: after.integrated - over - 0.01, shortTermMax: after.shortTermMax - over - 0.01, truePeak: settings.ceiling - 0.01 }
  }
  onProgress(1)
  return { before, after, polish: { ...polish, gain }, limited, strain, glued: polisher.deepest, held: polisher.held, short: after.integrated < settings.target - 0.2, balance }
}

const one = (v: number) => (Math.abs(v) < 0.05 ? '0.0' : v.toFixed(1))

/** What to tell the musician about a finished master. The first line always says how it came out. */
export function explainMaster(r: MasterReport, s: MasterSettings): string[] {
  if (!Number.isFinite(r.before.integrated)) return ['There is no sound to master yet.']
  const out: string[] = []
  const usual = s.target === -14 ? 'as loud as other songs on Spotify' : s.target > -14 ? 'louder than Spotify plays songs, so it will be turned down there' : 'quieter than most songs on Spotify'
  if (r.short) {
    out.push(`The loudest hits stand so far above the rest that Riff stopped at ${one(r.after.integrated)} LUFS instead of ${s.target}. Going further would have crushed them. Turn those hits down or add compression, then try again.`)
  } else {
    out.push(`The master is ${one(r.after.integrated)} LUFS, ${usual}, and its peaks stay under ${one(s.ceiling)} dB, so it won't distort when it is converted.`)
    if (r.strain > AUDIBLE_STRAIN) out.push(`To get there Riff had to press the loudest moments down by about ${Math.round(r.strain)} dB, so drums and loud words may sound flat. For more punch, turn down whatever sticks out or add compression to it.`)
  }
  if (r.before.range > 15) out.push(`The quiet parts are much quieter than the loud ones (${Math.round(r.before.range)} dB). That can be lovely, but they may get lost on a phone or in a car.`)
  return out
}

/** One plain sentence about a mix that hasn't been mastered. */
export function explainMix(l: Loudness, s: MasterSettings = DEFAULT_MASTER): string {
  if (!Number.isFinite(l.integrated)) return 'There is no sound yet.'
  const gap = Math.round(s.target - l.integrated)
  if (gap > 1) return `Your mix is ${gap} dB quieter than songs on Spotify. That's normal before mastering, and Riff brings it up when you export.`
  if (gap < -1) return `Your mix is ${-gap} dB louder than songs on Spotify, so it would be turned down there. Riff sets the right level when you export.`
  return 'Your mix is already about as loud as songs on Spotify.'
}
