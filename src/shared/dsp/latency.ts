// Measures how late the microphone hears what Riff plays, so recordings can be
// put back on the beat. A short sweep is easy to find in a recording even when
// the room is noisy or the speakers are quiet.

/** Rising sweep, 800 Hz to 6 kHz in 40 ms. */
export function testSweep(sampleRate: number): Float32Array {
  const n = Math.round(sampleRate * 0.04)
  const out = new Float32Array(n)
  const [lo, hi] = [800, 6000]
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate
    const window = Math.sin((Math.PI * i) / n) ** 2
    out[i] = 0.7 * window * Math.sin(2 * Math.PI * (lo * t + ((hi - lo) * t * t) / (2 * 0.04)))
  }
  return out
}

/** How well the sweep matches at each delay: 0 (nothing) to 1 (exactly there). */
function findSweep(x: Float32Array, sweep: Float32Array, from: number, to: number): { at: number; score: number } {
  let energy = 0
  for (const v of sweep) energy += v * v
  const n = sweep.length
  let best = { at: from, score: 0 }
  let local = 0
  for (let i = 0; i < n; i++) local += (x[from + i] ?? 0) ** 2
  for (let d = from; d < to; d++) {
    let dot = 0
    for (let i = 0; i < n; i++) dot += (x[d + i] ?? 0) * sweep[i]
    const score = local > 1e-10 ? Math.abs(dot) / Math.sqrt(local * energy) : 0
    if (score > best.score) best = { at: d, score }
    local += (x[d + n] ?? 0) ** 2 - (x[d] ?? 0) ** 2
    if (local < 0) local = 0
  }
  return best
}

export type LatencyResult = { ok: true; seconds: number; spread: number } | { ok: false; reason: 'not-heard' | 'unsteady' }

/**
 * `recorded` starts at the same moment as the first entry of `times` is counted
 * from; each sweep was scheduled at `times[i]` seconds into it.
 */
export function measureLatency(recorded: Float32Array, sampleRate: number, times: number[], maxDelay = 0.6): LatencyResult {
  const sweep = testSweep(sampleRate)
  const found: number[] = []
  for (const t of times) {
    const from = Math.round(t * sampleRate)
    const hit = findSweep(recorded, sweep, from, Math.min(recorded.length - sweep.length, from + Math.round(maxDelay * sampleRate)))
    if (hit.score > 0.35) found.push((hit.at - from) / sampleRate)
  }
  if (found.length < Math.ceil(times.length * 0.6)) return { ok: false, reason: 'not-heard' }
  found.sort((a, b) => a - b)
  const seconds = found[found.length >> 1]
  // Most of the sweeps have to agree; an echo or a slammed door is outvoted.
  const near = found.filter((v) => Math.abs(v - seconds) < 0.003)
  if (near.length < Math.ceil(times.length * 0.6)) return { ok: false, reason: 'unsteady' }
  return { ok: true, seconds: near.reduce((a, b) => a + b, 0) / near.length, spread: near.at(-1)! - near[0] }
}
