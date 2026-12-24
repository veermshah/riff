// How words sound. The CMU Pronouncing Dictionary knows about 125,000 English
// words and where they are stressed; it is packed small and only loaded when
// a voice sings. Words it has never seen are built from ones it knows, or
// spelled out by rule.

import { CONSONANTS, VOWELS, isVowel, spellOut, type Consonant, type Phoneme } from './phonemes'

export interface SpokenSyllable {
  phonemes: Phoneme[]
  /** 1 is where the word is stressed, 2 a little, 0 not. */
  stress: 0 | 1 | 2
}

/** A word's sounds, each vowel with its stress: "K", "AH0". */
type Sound = string

/** One character per sound in the packed dictionary, in this order from "!" up. */
export const PACKED: Sound[] = [...CONSONANTS, ...VOWELS.flatMap((v) => [0, 1, 2].map((s) => v + s))]
const FIRST = 33

/** Pack a dictionary: sorted words, each only what differs from the one before, and its sounds. */
export function pack(words: [string, Sound[]][]): string {
  let before = ''
  return [...words].sort(([a], [b]) => (a < b ? -1 : 1)).map(([w, sounds]) => {
    let same = 0
    while (same < 9 && same < w.length && w[same] === before[same]) same++
    before = w
    return same + w.slice(same) + ' ' + sounds.map((s) => String.fromCharCode(FIRST + PACKED.indexOf(s))).join('')
  }).join('\n')
}

/** Consonants that can open a syllable together. */
const OPENINGS = new Set(('B L|B R|D R|F L|F R|G L|G R|K L|K R|K W|P L|P R|S K|S L|S M|S N|S P|S T|S W|T R|T W|TH R|SH R|S T R|S K R|S P R|S P L|S K W|' +
  'D W|HH W|K Y|B Y|F Y|M Y|P Y|HH Y|V Y').split('|'))

const DIGITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine']

export class Pronouncer {
  private words = new Map<string, string>()

  /** Without a dictionary every word is spelled out by rule. */
  constructor(packed = '') {
    let before = ''
    for (const line of packed.split('\n')) {
      const space = line.indexOf(' ')
      if (space < 0) continue
      const word = before.slice(0, +line[0]) + line.slice(1, space)
      this.words.set(word, line.slice(space + 1))
      before = word
    }
  }

  private known(word: string): Sound[] | null {
    const s = this.words.get(word)
    return s === undefined ? null : Array.from(s, (c) => PACKED[c.charCodeAt(0) - FIRST])
  }

  /** The word itself, or one it is made from: walkin', heartbeats, streetlight. */
  private find(w: string, deep = 0): Sound[] | null {
    const whole = this.known(w)
    if (whole || deep > 2 || w.length < 3) return whole
    const from = (stem: string, ...ending: Sound[]) => { const s = this.find(stem, deep + 1); return s && [...s, ...ending] }
    const voiced = (s: Sound[] | null) => !!s && !['P', 'T', 'K', 'F', 'TH'].includes(s[s.length - 1])
    if (w.endsWith("in'")) {
      const s = this.find(w.slice(0, -1) + 'g', deep + 1)
      if (s) return [...s.slice(0, -1), 'N']
    }
    const plural = /^(.*?)'?s$/.exec(w)
    if (plural && !w.endsWith('ss')) {
      const s = this.find(plural[1], deep + 1) ?? (w.endsWith('es') ? this.find(w.slice(0, -2), deep + 1) : null)
      if (s) return ['S', 'Z', 'SH', 'ZH', 'CH', 'JH'].includes(s[s.length - 1]) ? [...s, 'IH0', 'Z'] : [...s, voiced(s) ? 'Z' : 'S']
    }
    if (w.endsWith('ed')) {
      const s = this.find(w.slice(0, -2), deep + 1) ?? this.find(w.slice(0, -1), deep + 1)
      if (s) return ['T', 'D'].includes(s[s.length - 1]) ? [...s, 'IH0', 'D'] : [...s, voiced(s) ? 'D' : 'T']
    }
    const simple = w.endsWith('ing') ? from(w.slice(0, -3), 'IH0', 'NG') ?? from(w.slice(0, -3) + 'e', 'IH0', 'NG')
      : w.endsWith('ly') ? from(w.slice(0, -2), 'L', 'IY0')
      : w.endsWith('er') ? from(w.slice(0, -2), 'ER0')
      : w.endsWith('less') ? from(w.slice(0, -4), 'L', 'AH0', 'S')
      : w.endsWith('ness') ? from(w.slice(0, -4), 'N', 'AH0', 'S') : null
    if (simple) return simple
    // Two words in one, the longest first part that leaves a real second one.
    for (let i = w.length - 3; i >= 3; i--) {
      const a = this.known(w.slice(0, i)), b = a && this.known(w.slice(i))
      if (a && b) return [...a, ...b.map((s) => s.replace('1', '2'))]
    }
    return null
  }

  /** A word as it is sung, syllable by syllable. Empty for something that isn't a word. */
  say(word: string): SpokenSyllable[] {
    const w = word.toLowerCase().replace(/[’‘`]/g, "'").normalize('NFD').replace(/[^a-z0-9']/g, '').replace(/^'+(?!cause|til|em|bout|round|tis|twas)/, '').replace(/(?<!in)'+$/, '')
    if (/\d/.test(w)) return [...w].flatMap((d) => (DIGITS[+d] ? this.say(DIGITS[+d]) : []))
    if (!w.replace(/'/g, '')) return []
    const sounds = this.find(w) ?? this.find(w.replace(/'/g, '')) ?? guess(w)
    return split(sounds)
  }
}

/** Rules know no stress, so the first full vowel gets it. */
function guess(word: string): Sound[] {
  let first = true
  return spellOut(word).map((p) => {
    if (!isVowel(p)) return p
    const s = `${p}${first ? 1 : 0}`
    first = false
    return s
  })
}

/** Cut a word into syllables, each opening with as many consonants as English allows. */
function split(sounds: Sound[]): SpokenSyllable[] {
  const vowels = sounds.flatMap((s, i) => (/\d/.test(s) ? [i] : []))
  if (!vowels.length) return sounds.length ? [{ phonemes: ['AH', ...(sounds as Consonant[])], stress: 0 }] : []
  const cuts = [0]
  for (let i = 1; i < vowels.length; i++) {
    let c = vowels[i]
    while (c - 1 > vowels[i - 1] && ((c === vowels[i] && sounds[c - 1] !== 'NG') || OPENINGS.has(sounds.slice(c - 1, vowels[i]).join(' ')))) c--
    cuts.push(c)
  }
  return vowels.map((v, i) => ({
    phonemes: sounds.slice(cuts[i], cuts[i + 1]).map((s) => s.replace(/\d/, '') as Phoneme),
    stress: +sounds[v].slice(-1) as 0 | 1 | 2
  }))
}
