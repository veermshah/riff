import { ODD_WORDS } from './syllableWords'

// Syllables are what singing is counted in: each one needs its own note, or at
// least its own moment. Spelling rules get most English words right, and a
// short list has the common ones they get wrong.

const odd = new Map(Object.entries(ODD_WORDS).flatMap(([n, words]) => words.split(' ').map((w): [string, number] => [w, +n])))

const bare = (word: string) => word.toLowerCase().replace(/[^a-zà-ÿ]/g, '')

function bySpelling(w: string): number {
  if (w.length <= 2) return 1
  const s = w
    // A y that starts a syllable is a consonant, and the u after a q is silent.
    .replace(/^y/, 'Y').replace(/([aeiou])y(?=[aeiou])/g, '$1Y').replace(/qu/g, 'qw')
    // Silent e: "time", "times", "timed", but not "table", "boxes" or "wanted".
    .replace(/(?:[^laeiouy]es|[^aeiouytd]ed|[^aeiouy]e)$/, (m) =>
      /(?:[sxzcg]|[sc]h)es$/.test(w) || /[^aeiouy]le$/.test(w) ? m : m.replace(/e(?=[sd]?$)/, ''))
    .replace(/([^aeiouy])les$/, '$1els')
    .replace(/([aeiouy][^aeiouy]{1,2})e(?=(?:ly|less|ness|ments?|ful|fully|some|where|times?|body|self|lessly|lessness)$)/, '$1')
  let n = (s.match(/[aeiouyà-ÿ]+/g) ?? []).length
  // Two vowels in a row that are both sung: "lion", "being".
  if (/(?:[^aeiou]ia|io(?!u|n)|[^tscgx]ion|iu|[^qg]ua[^r]|uou|eo(?!u)|ying|[^f]uel|ia[^n]|[aeo]ing)/.test(s) && !/tia|cia|sion|tion|geo|eon|cious|gious/.test(s)) n++
  if (/ism$/.test(s)) n++
  return Math.max(1, n)
}

/** How many syllables a word has when it is sung. 0 for something that isn't a word. */
export function countWord(word: string): number {
  const digits = word.match(/\d/g)?.length ?? 0
  const w = bare(word)
  if (!w) return digits
  // "didn't" and "wasn't" have one more than "did" and "was"; "don't" doesn't.
  const extra = /[ds]n['’]t\W*$/i.test(word) ? 1 : 0
  return digits + extra + (odd.get(w) ?? bySpelling(w))
}

const wordsOf = (line: string) => line.split(/\s+/).flatMap((w) => w.split(/(?<=[\p{L}\p{N}][-–—]+)(?=[\p{L}\p{N}])/u)).filter(Boolean)

/** The words of a line that are sung, punctuation still attached. "Half-light" counts as two. */
export const sungWords = (line: string) => wordsOf(line).filter((w) => countWord(w) > 0)

export const countSyllables = (line: string) => wordsOf(line).reduce((n, w) => n + countWord(w), 0)

const PAIRS = /^(?:ia|io|iu|ie|ea|eo|ei|ua|uo|ue|ui|oe|oi|ao|ye|ya|yi)/
/** A consonant sound, with any silent vowel that hangs on to it. */
const UNIT = /(?:th|sh|ch|ph|wh|gh|ck|ng|[^aeiouyà-ÿ])['’]?[aeiouy]*/gi
/** Consonants that open a syllable together. */
const OPENING = /^(?:[bcfgp][rl]|[dtw]r|t?thr|shr|[ts]w|str|spr|scr)$/i

/** Split a word where a singer would: "something" is some-thing. The pieces put together are the word again. */
export function splitWord(word: string): string[] {
  const want = countWord(word)
  if (want < 2) return [word]
  // Where each vowel sound sits in the word.
  const spots: [number, number][] = []
  for (const m of word.matchAll(/[aeiouyà-ÿ]+/gi)) {
    let at = m.index
    let group = m[0]
    if (/^y./i.test(group) && (at === 0 || !/[a-zà-ÿ]/i.test(word[at - 1]))) { at++; group = group.slice(1) }
    if (/[qg]/i.test(word[at - 1] ?? '') && /^u./i.test(group)) { at++; group = group.slice(1) }
    spots.push([at, at + group.length])
  }
  const pair = () => spots.findIndex(([a, b]) => b - a > 1 && PAIRS.test(word.slice(a, b).toLowerCase()))
  const last = spots.at(-1)
  // An e at the end is silent, unless the word comes up short without it.
  if (last && spots.length > 1 && /^e[sd]?\W*$/i.test(word.slice(last[0])) && !/[^aeiouy]l$/i.test(word.slice(0, last[0]))) {
    spots.pop()
    if (spots.length < want && pair() < 0) spots.push(last)
  }
  while (spots.length > want) {
    const middle = spots.slice(1, -1)
    const e = middle.find(([a, b]) => b - a === 1 && word[a].toLowerCase() === 'e')
    spots.splice(spots.indexOf(e ?? middle[0] ?? spots[spots.length - 1]), 1)
  }
  while (spots.length < want) {
    const i = pair() >= 0 ? pair() : spots.findIndex(([a, b]) => b - a > 1)
    if (i < 0) break
    const [a, b] = spots[i]
    spots.splice(i, 1, [a, a + 1], [a + 1, b])
  }
  const cuts = spots.slice(1).map(([next], i) => {
    const from = spots[i][1]
    const units = [...word.slice(from, next).matchAll(UNIT)].map((m) => ({ at: from + m.index, text: m[0] }))
    const end = units.at(-1)
    if (!end) return next
    // "little" is lit-tle.
    if (/^l/i.test(end.text) && /^e\W*$/i.test(word.slice(next)) && units.length > 1) return units[units.length - 2].at
    if (units.length === 1) return /^(?:ck|ng|x)/i.test(end.text) ? next : end.at
    const two = units[units.length - 2]
    return OPENING.test(two.text + end.text) ? two.at : end.at
  })
  // "didn't", "rhythm": a syllable without a vowel of its own.
  if (cuts.length < want - 1) {
    const tail = /(?:n['’]t|(?:th|[^aeiou])m)\W*$/i.exec(word)
    if (tail && tail.index > 0) cuts.push(tail.index)
  }
  cuts.sort((a, b) => a - b)
  return [0, ...cuts].map((c, i) => word.slice(c, cuts[i] ?? word.length)).filter(Boolean)
}
