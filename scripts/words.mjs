// Packs the CMU Pronouncing Dictionary into src/renderer/src/assets/words.bin.
// Get it first: https://github.com/cmusphinx/cmudict (cmudict.dict, BSD licence, see words-LICENSE.txt).
// node scripts/words.mjs path/to/cmudict.dict
import { readFileSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { build } from 'vite'

const { output } = await build({ configFile: false, logLevel: 'error', build: { write: false, ssr: 'src/shared/vocals/pronounce.ts' } })
const { pack, Pronouncer } = await import(`data:text/javascript,${encodeURIComponent(output[0].code)}`)
const words = readFileSync(process.argv[2], 'utf8').split('\n').flatMap((line) => {
  const [word, ...sounds] = line.replace(/ #.*/, '').trim().split(' ')
  // One way to say each word, and no abbreviations.
  return word && /^[a-z']+$/.test(word) && sounds.length ? [[word, sounds]] : []
})
const packed = pack(words)
const back = new Pronouncer(packed)
console.log(words.length, 'words;', JSON.stringify(back.say('streetlights')))
const zipped = gzipSync(Buffer.from(packed, 'latin1'), { level: 9 })
writeFileSync('src/renderer/src/assets/words.bin', zipped)
console.log(zipped.length, 'bytes')
