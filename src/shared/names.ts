// Names of artists and songs: spotting them in what a musician types, and
// keeping them out of what is made from it.

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Take names out of a description, with the words that only led up to them. */
export function withoutNames(text: string, names: readonly string[]): string {
  let out = text
  for (const name of [...names].sort((a, b) => b.length - a.length)) {
    const n = name.trim()
    if (n.length < 2) continue
    const lead = '(?:(?:very |a lot |much |just )?(?:in the (?:style|vein|spirit) of|reminiscent of|inspired by|similar to|sounds? like|like|à la|a la)\\s+)?'
    out = out.replace(new RegExp(`${lead}(?<![\\p{L}\\p{N}])${escaped(n)}(?:['’]s?)?(?:[- ](?:style|esque|type|inspired|like))?(?![\\p{L}\\p{N}])`, 'giu'), '')
  }
  return out === text ? text : out.replace(/\(\s*\)/g, '').replace(/\s+([,.;:!?])/g, '$1').replace(/([,;:])(?:\s*[,;:])+/g, '$1').replace(/\s{2,}/g, ' ').replace(/^[\s,;:.-]+|[\s,;:-]+$/g, '').trim()
}

const PLAIN = 'a|an|the|it|its|this|that|these|those|my|your|our|me|you|we|i|when|if|in|on|at|to|for|so|very|really|something|someone|slow|fast|old|new|rain|summer|winter|night|home'

/** Whether a style mentions somebody or something to sound like, which the AI band may not know. */
export const namesSomeone = (text: string) =>
  /\b(?:in the (?:style|vein|spirit) of|similar to|inspired by|reminiscent of|à la|a la|type beat|vibes? of|feel of)\b/i.test(text)
  || new RegExp(`(?<!\\b(?:i|we|you|they|i'd|would|also|really)\\s)\\b(?:like|as)\\s+(?!(?:${PLAIN})\\b)\\p{L}`, 'iu').test(text)
  || /\b\p{Lu}[\p{L}.'’]+(?:\s+\p{Lu}[\p{L}.'’]+)*[- ](?:style|type|esque|vibes?)\b/u.test(text)
