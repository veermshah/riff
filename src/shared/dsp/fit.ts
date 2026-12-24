import { cutAndSpeed, gridOnsets, matchOnsets, onsetsOf, placeMatch, type Placement } from './align'

/** Longest ring-out kept after the last bar, in seconds. */
const TAIL = 4

export interface FitJob {
  audio: Float32Array[]
  sampleRate: number
  /** The song as Riff plays it, to compare with. Without it only the tempo is known. */
  guide: Float32Array[] | null
  guideRate: number
  /** The model played along to something, so it starts about where it should. */
  along: boolean
  bpm: number
  /** Length of the song. */
  seconds: number
}

export interface Fit extends Placement {
  channels: Float32Array[]
}

/** Put generated music on the song's beat, starting at the song's first moment and as long as the song needs. */
export function fitToSong(job: FitJob): Fit {
  const { audio, sampleRate, guide, bpm, seconds } = job
  const mine = onsetsOf(audio, sampleRate)
  const placement = guide
    ? placeMatch(matchOnsets(onsetsOf(guide, job.guideRate), mine, 0.6), seconds)
    // Told only the tempo, it can come in anywhere up to half a bar off.
    : placeMatch(matchOnsets(gridOnsets(seconds, bpm), mine, job.along ? 0.2 : 120 / bpm), seconds, 0.12)
  const { trim, speed } = placement
  const left = audio[0].length / sampleRate - trim
  const length = Math.max(1, Math.round(Math.min(left / speed, seconds + TAIL) * sampleRate))
  const channels = audio.map((c) => cutAndSpeed(c, sampleRate, trim, speed, length))
  // Music that would have gone on fades instead of stopping dead.
  if (left / speed > seconds + TAIL + 0.05) for (const c of channels) fadeOut(c, Math.min(length, Math.round(2.5 * sampleRate)))
  return { ...placement, channels }
}

function fadeOut(x: Float32Array, n: number) {
  for (let i = 0; i < n; i++) x[x.length - n + i] *= 0.5 + 0.5 * Math.cos((Math.PI * i) / n)
}
