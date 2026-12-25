// Writes src/renderer/public/third-party-notices.txt: everything Riff ships
// that other people made, with the licences they ask to be passed on.
//
//   npm run notices             write it again after adding or updating a dependency
//   npm run notices -- --check  only say whether it is up to date (CI does this)
//
// Packages come from package-lock.json. Fonts, sounds, data and models are
// listed by hand below; keep them right when you add some. A package with a
// licence nobody has looked at stops the script.

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const OUT = resolve('src/renderer/public/third-party-notices.txt')
const text = (name) => readFileSync(join('scripts/licences', name), 'utf8').replace(/\r/g, '').trim()

/** Licences that let anyone use and pass on the work, commercially too, when the notice stays with it. */
const FINE = new Set(['MIT', 'ISC', '0BSD', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', 'MPL-2.0', 'CC0-1.0', 'Unlicense', 'BlueOak-1.0.0'])
/** Packages that need more than their notice, and what Riff does about it. */
const CHECKED = {
  '@breezystack/lamejs': {
    licence: 'LGPL-3.0',
    note: 'The MP3 encoder: a JavaScript version of LAME (https://lame.sourceforge.net). Riff uses it unchanged and loads it as a separate file, only when you save an MP3. To use a changed copy, point package.json at it and build Riff from its public source.'
  }
}

// -- Packages --------------------------------------------------------------------

const lock = JSON.parse(readFileSync('package-lock.json', 'utf8')).packages
const unknown = []
const packages = new Map()
for (const [path, entry] of Object.entries(lock)) {
  // Types are gone by the time the app is built.
  if (!path || entry.dev || /node_modules\/(@types\/|undici-types$)/.test(path)) continue
  if (!existsSync(join(path, 'package.json'))) {
    if (entry.optional) continue
    throw new Error(`${path} is not installed. Run npm ci first.`)
  }
  const pkg = JSON.parse(readFileSync(join(path, 'package.json'), 'utf8'))
  const checked = CHECKED[pkg.name]
  const licence = checked?.licence ?? (typeof pkg.license === 'string' ? pkg.license : pkg.license?.type ?? 'none given')
  if (!checked && !FINE.has(licence)) unknown.push(`${pkg.name}: ${licence}`)
  const file = readdirSync(path).find((f) => /^(licen[cs]e|copying)/i.test(f))
  const author = typeof pkg.author === 'string' ? pkg.author : pkg.author?.name
  const own = file ? readFileSync(join(path, file), 'utf8').replace(/\r/g, '').trim() : `${author ? `Copyright (c) ${author}` : 'No copyright line given.'}\nLicensed under ${licence}.`
  const repo = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url ?? pkg.homepage ?? ''
  const link = repo.replace(/^git\+/, '').replace(/^git:/, 'https:').replace(/\.git$/, '').replace(/^github:/, 'https://github.com/')
  packages.set(pkg.name, { name: pkg.name, licence, link, note: checked?.note, own })
}
if (unknown.length) {
  console.error(`Look at these licences, then add them to scripts/notices.mjs or drop the package:\n${unknown.join('\n')}`)
  process.exit(1)
}

// -- Everything else ----------------------------------------------------------------

const OTHERS = [
  {
    name: 'Electron and Chromium', licence: 'MIT, BSD and others', link: 'https://www.electronjs.org',
    note: 'Only in the desktop app. Their notices are in LICENSE.electron.txt and LICENSES.chromium.html, which come with it.'
  },
  { name: 'Shrikhand (font)', licence: 'OFL-1.1', link: 'https://fonts.google.com/specimen/Shrikhand', own: 'Copyright (c) 2015 Jonny Pinhorn (jonpinhorn.typedesign@gmail.com)' },
  { name: 'Courier Prime (font)', licence: 'OFL-1.1', link: 'https://github.com/quoteunquoteapps/CourierPrime', own: 'Copyright 2015 The Courier Prime Project Authors (https://github.com/quoteunquoteapps/CourierPrime).' },
  { name: 'Anton (font)', licence: 'OFL-1.1', link: 'https://fonts.google.com/specimen/Anton', own: 'Copyright 2020 The Anton Project Authors (https://github.com/googlefonts/AntonFont.git)' },
  { name: 'DM Serif Display (font)', licence: 'OFL-1.1', link: 'https://fonts.google.com/specimen/DM+Serif+Display', own: "Copyright 2014-2018 Adobe (http://www.adobe.com/), with Reserved Font Name 'Source'. All Rights Reserved. Source is a trademark of Adobe in the United States and/or other countries. Copyright 2019 Google LLC." },
  { name: 'Permanent Marker (font)', licence: 'Apache-2.0', link: 'https://fonts.google.com/specimen/Permanent+Marker', own: 'By Font Diner.' },
  {
    name: 'Fluid (R3) General MIDI SoundFont', licence: 'MIT', link: 'https://github.com/gleitz/midi-js-soundfonts',
    note: 'The recorded instruments that are not listed below.', own: 'Copyright (c) 2000-2002, 2008 Frank Wen'
  },
  {
    name: 'midi-js-soundfonts', licence: 'CC-BY-3.0', link: 'https://github.com/gleitz/midi-js-soundfonts',
    note: 'The recordings of that SoundFont, note by note, by Benjamin Gleitzman. Used unchanged, under https://creativecommons.org/licenses/by/3.0/us/'
  },
  {
    name: 'Sonic Pi samples', licence: 'CC0-1.0', link: 'https://github.com/sonic-pi-net/sonic-pi/tree/main/etc/samples',
    note: 'The older drum kits, given to the public domain by their makers on freesound.org. Converted to mono WAV, levelled and shortened.'
  },
  {
    name: 'Salamander Grand Piano V3', licence: 'CC-BY-3.0', link: 'https://github.com/sfzinstruments/SalamanderGrandPiano',
    note: 'The Studio Piano, by Alexander Holm. Shortened, tuned, levelled and changed in tone, under https://creativecommons.org/licenses/by/3.0/'
  },
  {
    name: 'jRhodes3d', licence: 'CC-BY-4.0', link: 'https://github.com/sfzinstruments/jlearman.jRhodes3d',
    note: 'The Rhodes, by Jeff Learman. Shortened, levelled and changed in tone, under https://creativecommons.org/licenses/by/4.0/'
  },
  {
    name: 'DRSKit 2.1', licence: 'CC-BY-4.0', link: 'https://drumgizmo.org/wiki/doku.php?id=kits:drskit',
    note: 'The Studio Kit, by the DrumGizmo team and DRSDrums. Mixed, shortened, levelled and changed in tone, under https://creativecommons.org/licenses/by/4.0/'
  },
  {
    name: 'VS Chamber Orchestra: Community Edition and Versilian Community Sample Library', licence: 'CC0-1.0', link: 'https://github.com/sgossner/VSCO-2-CE and https://github.com/sgossner/VCSL',
    note: 'The Chamber Strings, the Felt Piano and the claps, by Sam Gossner, Simon Dalzell and Versilian Studios. Changed by Riff.'
  },
  {
    name: 'Karoryfer Lecolds sample libraries', licence: 'CC0-1.0', link: 'https://github.com/sfzinstruments',
    note: 'Growlybass, Emilyguitar, Black And Green Guitars and Big Rusty Drums: the Studio Bass, the Indie and Crunch Guitars and the Garage and Pop Kits. Changed by Riff.'
  },
  {
    name: 'Virtuosity Drums', licence: 'CC0-1.0', link: 'https://github.com/sfzinstruments/virtuosity_drums',
    note: 'The Dusty Kit and the cowbells, by Versilian Studios, Karoryfer Lecolds and Austin McMahon. Changed by Riff.'
  },
  {
    name: 'Martin HD-28 samples from the Discord SFZ GM Bank', licence: 'CC0-1.0', link: 'https://github.com/sfzinstruments/Discord-SFZ-GM-Bank',
    note: 'The Folk Guitar, by Jeff Learman. Changed by Riff.'
  },
  {
    name: 'The CMU Pronouncing Dictionary', licence: 'BSD-2-Clause', link: 'https://github.com/cmusphinx/cmudict',
    note: 'How words sound and how many syllables they have, packed smaller.', own: readFileSync('src/renderer/src/assets/words-LICENSE.txt', 'utf8').trim()
  },
  {
    name: 'ONNX Runtime (the compiled part)', licence: 'MIT', link: 'https://github.com/microsoft/onnxruntime',
    note: 'Runs the guide voices. What it is itself built from is listed at the end of this file.', own: 'Copyright (c) Microsoft Corporation'
  },
  {
    name: 'Kokoro-82M (guide voices)', licence: 'Apache-2.0', link: 'https://huggingface.co/hexgrad/Kokoro-82M',
    note: 'Not part of Riff. It is downloaded from Hugging Face the first time you ask for a guide voice.'
  },
  {
    name: 'ACE-Step 1.5 (AI backing music)', licence: 'MIT', link: 'https://github.com/ace-step/ACE-Step-1.5',
    note: 'Not part of Riff. You install it yourself, with help from the desktop app.'
  },
  {
    name: 'The ChatGPT logo', licence: 'a trademark of OpenAI', link: 'https://openai.com/brand',
    note: 'Shown on the "Continue with ChatGPT" button only. It is not covered by Riff\'s licence, and Riff is not made or endorsed by OpenAI.'
  }
]

// -- The file ---------------------------------------------------------------------

const line = '-'.repeat(78)
const entry = ({ name, licence, link, note, own }) => [line, name, `Licence: ${licence}`, link, note && `\n${note}`, own && `\n${own}`].filter(Boolean).join('\n')
const full = (title, name) => `${line}\n${title}\n\n${text(name)}`

const out = `Riff is made by Veer Shah and is free to use, change and pass on under the MIT licence (see LICENSE).
It includes the work of others, listed here with their licences.
This file is written by scripts/notices.mjs.

FONTS, SOUNDS, DATA AND MODELS

${OTHERS.map(entry).join('\n\n')}

CODE

${[...packages.values()].sort((a, b) => (a.name < b.name ? -1 : 1)).map(entry).join('\n\n')}

LICENCES IN FULL

${[
  full('MIT License', 'MIT.txt'),
  full('SIL Open Font License 1.1', 'OFL-1.1.txt'),
  full('Apache License 2.0', 'Apache-2.0.txt'),
  full('Mozilla Public License 2.0', 'MPL-2.0.txt'),
  full('GNU Lesser General Public License 3.0', 'LGPL-3.0.txt'),
  full('GNU General Public License 3.0, which the one above builds on', 'GPL-3.0.txt'),
  full('What ONNX Runtime is built from', 'onnxruntime-1.31.1-notices.txt')
].join('\n\n')}
`

const same = existsSync(OUT) && readFileSync(OUT, 'utf8').replace(/\r/g, '') === out
if (process.argv.includes('--check')) {
  if (!same) {
    console.error('The third-party notices are out of date. Run npm run notices and commit the file.')
    process.exit(1)
  }
  console.log('The third-party notices are up to date.')
} else {
  writeFileSync(OUT, out)
  console.log(`${packages.size} packages and ${OTHERS.length} other works, ${Math.round(out.length / 1024)} KB`)
}
