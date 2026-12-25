// Measures the recordings of the studio instruments, for whoever changes them
// without being able to listen: tuning, timing, levels, clipping, clicks at the
// end, and whether soft hits really are darker than hard ones.
//
//   node scripts/check-samples.mjs [instrument id ...]
//
// Exits with an error when something is outside its limit. Needs ffmpeg on PATH.

import { statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runnerImport } from 'vite'
import { centroid, cents, cut, db, decode, hitLoudness, onset, peak, rms } from './studio/dsp.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const samples = join(root, 'src/renderer/public/samples')
const { module: inst } = await runnerImport(join(root, 'src/shared/instruments.ts'), {
  configFile: false,
  resolve: { alias: { '@shared': join(root, 'src/shared') } }
})

const LIMITS = { cents: 8, onsetMs: 3, stepDb: 4, peakDb: -0.1, endDb: -50, megabytes: 5, allMegabytes: 30 }
const wanted = process.argv.slice(2)
const problems = []
const fail = (ok, what) => { if (!ok) problems.push(what) }
const f1 = (n) => n.toFixed(1)
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length
const top = (a) => Math.max(...a.map(Math.abs))
let all = 0

/** What is left in the last 3 ms, against the loudest moment. A click is a sound that stops before it is silent. */
const endLevel = (ch) => db(peak(cut(ch, ch[0].length / 44100 - 0.003, 1e6)) / peak(ch))

for (const def of inst.CATALOG.filter((d) => (d.kind === 'layered' || d.kind === 'hits') && (!wanted.length || wanted.includes(d.id)))) {
  const files = inst.sampleFiles(def)
  const size = files.reduce((a, f) => a + statSync(join(samples, f)).size, 0) / 1e6
  all += size
  fail(size <= LIMITS.megabytes, `${def.id} is ${f1(size)} MB`)
  let decoded = 0
  const read = (file) => {
    const ch = decode(join(samples, file))
    decoded += (ch.length * ch[0].length * (48000 / 44100) * 4) / 1e6
    fail(db(peak(ch)) <= LIMITS.peakDb, `${file} peaks at ${f1(db(peak(ch)))} dB`)
    fail(onset(ch) * 1000 <= LIMITS.onsetMs, `${file} starts ${f1(onset(ch) * 1000)} ms late`)
    if (!def.loop) fail(endLevel(ch) <= LIMITS.endDb, `${file} stops at ${f1(endLevel(ch))} dB`)
    return ch
  }
  if (def.kind === 'layered') {
    console.log(`\n${def.id}  ${f1(size)} MB, ${files.length} files`)
    const bright = []
    for (let layer = 0; layer < def.layers; layer++) {
      const rows = []
      for (const m of def.notes) for (let take = 0; take < def.takes; take++) {
        const file = inst.layerFile(def, m, layer, take)
        const ch = read(file)
        const off = cents(ch, m, def.loop ? { from: 0.6, seconds: 3.6, sway: true } : undefined)
        const home = m >= def.home[0] - 2 && m <= def.home[1] + 2
        if (home) fail(Math.abs(off) <= LIMITS.cents, `${file} is ${f1(off)} cents out`)
        rows.push({ m, off, home, start: onset(ch) * 1000, level: rms(ch), peak: db(peak(ch)), long: ch[0].length / 44100, bright: centroid(ch) })
      }
      const steps = rows.slice(1).map((r, i) => r.level - rows[i].level)
      fail(top(steps) <= LIMITS.stepDb, `${def.id} strength ${layer + 1} jumps ${f1(top(steps))} dB between neighbours`)
      bright.push(mean(rows.map((r) => r.bright)))
      const home = rows.filter((r) => r.home)
      console.log(
        `  strength ${layer + 1}: tuning ${f1(mean(home.map((r) => Math.abs(r.off))))} cents (worst ${f1(top(home.map((r) => r.off)))}, whole range ${f1(top(rows.map((r) => r.off)))}), ` +
        `starts within ${f1(top(rows.map((r) => r.start)))} ms, neighbours within ${f1(top(steps))} dB, peak ${f1(Math.max(...rows.map((r) => r.peak)))} dB, ` +
        `${f1(Math.min(...rows.map((r) => r.long)))}-${f1(Math.max(...rows.map((r) => r.long)))} s, brightness ${Math.round(bright[layer])} Hz`)
    }
    for (let i = 1; i < bright.length; i++) fail(bright[i] > bright[i - 1], `${def.id} strength ${i} is brighter than ${i + 1}`)
  } else {
    console.log(`\n${def.id}  ${f1(size)} MB, ${files.length} files`)
    for (const [sound, takes] of Object.entries(def.hits)) {
      const rows = takes.map((n, layer) => {
        const chs = Array.from({ length: n }, (_, take) => read(inst.hitFile(def, sound, layer, take)))
        return { bright: mean(chs.map((c) => centroid(c, 0.2))), loud: mean(chs.map(hitLoudness)), peak: Math.max(...chs.map((c) => db(peak(c)))), start: Math.max(...chs.map(onset)) * 1000, long: Math.max(...chs.map((c) => c[0].length)) / 44100 }
      })
      if (['kick', 'snare', 'hat'].includes(sound)) for (let i = 1; i < rows.length; i++) fail(rows[i].bright > rows[i - 1].bright, `${def.id} ${sound} strength ${i} is brighter than ${i + 1}`)
      console.log(`  ${sound.padEnd(8)} ${takes.join('+').padEnd(6)} brightness ${rows.map((r) => Math.round(r.bright)).join(' < ')} Hz, loudness ${rows.map((r) => f1(r.loud)).join(' ')}, peak ${rows.map((r) => f1(r.peak)).join(' ')} dB, starts within ${f1(Math.max(...rows.map((r) => r.start)))} ms, ${f1(Math.max(...rows.map((r) => r.long)))} s`)
    }
  }
  console.log(`  ${Math.round(decoded)} MB in memory once loaded`)
}
console.log(`\n${f1(all)} MB in all`)
fail(all <= LIMITS.allMegabytes, `${f1(all)} MB is over the limit`)
if (problems.length) {
  console.error(`\n${problems.length} to look at:\n${problems.join('\n')}`)
  process.exit(1)
}
