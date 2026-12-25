// Builds the recordings of the studio instruments (the ones with several
// strengths per note) from the sources in scripts/studio/sources.mjs, into
// src/renderer/public/samples/<instrument id>. The trap kit has no source: it
// is worked out here from nothing.
//
//   node scripts/studio-samples.mjs             every instrument
//   node scripts/studio-samples.mjs rhodes      only this one
//   RIFF_SOUNDS=/some/folder ...                keep the downloads there (about 2 GB)
//
// Needs ffmpeg on PATH. Afterwards run scripts/fetch-samples.mjs, which
// measures how loud each instrument is, and scripts/check-samples.mjs.

import { rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runnerImport } from 'vite'
import { db, gain, hitLoudness, peak, rms, round, scale, writeMp3, writeWav } from './studio/dsp.mjs'
import { hit, LOUDNESS } from './studio/kits.mjs'
import { PITCHED, pitched } from './studio/pitched.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'src/renderer/public/samples')
const { module: inst } = await runnerImport(join(root, 'src/shared/instruments.ts'), {
  configFile: false,
  resolve: { alias: { '@shared': join(root, 'src/shared') } }
})

// Every note is saved this loud (RMS of the first 0.6 s, dBFS)...
const NOTE_RMS_DB = -20
// ...with no peak above this, which leaves room for what MP3 adds. The first
// spike of a note may be rounded off by 3 dB to get there, not more.
const NOTE_PEAK_DB = -1.5
// How far over full scale a drum's spike may reach before it is rounded off.
const HIT_PEAK_DB = 4.5

async function makeNotes(def) {
  const { q, tilt } = PITCHED[def.id]
  for (const m of def.notes) {
    for (let layer = 0; layer < def.layers; layer++) {
      for (let take = 0; take < def.takes; take++) {
        const ch = await pitched(def.id, m, layer, take)
        const want = NOTE_RMS_DB - Math.max(0, (m - 72) / 12) * tilt
        const g = Math.min(want - rms(ch), NOTE_PEAK_DB + 3 - db(peak(ch)))
        writeMp3(join(out, inst.layerFile(def, m, layer, take)), round(scale(ch, gain(g)), gain(NOTE_PEAK_DB)), q)
      }
    }
  }
}

async function makeHits(def) {
  for (const [sound, takes] of Object.entries(def.hits)) {
    for (const [layer, n] of takes.entries()) {
      for (let take = 0; take < n; take++) {
        const ch = await hit(def.id, sound, layer, take)
        // As loud as the same drum in the older kits, unless that would take more than rounding off its spikes.
        const g = Math.min(LOUDNESS[sound] - hitLoudness(ch), HIT_PEAK_DB - db(peak(ch)))
        writeWav(join(out, inst.hitFile(def, sound, layer, take)), round(scale(ch, gain(g))))
      }
    }
  }
}

const wanted = process.argv.slice(2)
for (const def of inst.CATALOG.filter((d) => (d.kind === 'layered' || d.kind === 'hits') && (!wanted.length || wanted.includes(d.id)))) {
  const began = Date.now()
  rmSync(join(out, def.id), { recursive: true, force: true })
  await (def.kind === 'hits' ? makeHits(def) : makeNotes(def))
  console.log(`${def.id.padEnd(16)} ${inst.sampleFiles(def).length} files in ${Math.round((Date.now() - began) / 1000)} s`)
}
