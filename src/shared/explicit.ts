// A small word check for lyrics. It only points at lines worth a second look;
// whether a song is marked explicit is the singer's decision.

export interface WordFound {
  word: string
  line: string
  /** Swearing nearly always means explicit; the others depend on the story. */
  kind: 'swearing' | 'theme'
}

const SWEARING = [
  /\b\w*fuck\w*/iu, /\b(bull|horse)?shit\w*/iu, /\bbitch\w*/iu, /\bcunts?\b/iu, /\bass(hole|es)?\b/iu, /\bbastards?\b/iu, /\bdick(s|head\w*)?\b/iu, /\bpuss(y|ies)\b/iu,
  /\bcocks?(sucker\w*)?\b/iu, /\bmotherf\w*/iu, /\bgoddamn\w*/iu, /\bwhores?\b/iu, /\bsluts?\b/iu, /\bn[i1]gg\w*/iu, /\bfag(got)?s?\b/iu, /\b(f|sh|b)\*+\w*/iu,
  // A few of the most common ones in other languages people sing in.
  /\bputas?\b/iu, /\bmierda\b/iu, /\bjoder\b/iu, /\bputain\b/iu, /\bmerde\b/iu, /\bschei(ß|ss)\w*/iu, /\bcazzo\b/iu, /\bporra\b/iu, /\bcaralho\b/iu
]
const THEMES = [
  /\bcocaine\b/iu, /\bheroin\b/iu, /\bcrack pipe\b/iu, /\bketamine\b/iu, /\bmeth\b/iu, /\bmolly\b/iu, /\bweed\b/iu, /\boverdos\w*/iu, /\bpills?\b/iu,
  /\bsex\w*/iu, /\bnaked\b/iu, /\bhorny\b/iu, /\borgasm\w*/iu, /\bstrip(per|club)\w*/iu,
  /\bkill(s|ed|ing|er)?\b/iu, /\bmurder\w*/iu, /\bguns?\b/iu, /\bgunshots?\b/iu, /\bsuicid\w*/iu, /\brap(e|ed|ist)\b/iu, /\bstab(bed|bing)?\b/iu
]

export function explicitWords(lyrics: string): WordFound[] {
  const found = new Map<string, WordFound>()
  for (const raw of lyrics.split('\n')) {
    const line = raw.trim()
    if (!line || /^\[.*\]$/.test(line)) continue
    for (const [list, kind] of [[SWEARING, 'swearing'], [THEMES, 'theme']] as const) {
      for (const re of list) {
        const word = re.exec(line)?.[0].toLowerCase()
        if (word && !found.has(word)) found.set(word, { word, line, kind })
      }
    }
  }
  return [...found.values()].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'swearing' ? -1 : 1)).slice(0, 12)
}

/** What Riff would suggest, and nothing at all when there is no text to read. */
export function suggestExplicit(lyrics: string): 'yes' | 'maybe' | 'no' | null {
  if (!lyrics.trim()) return null
  const found = explicitWords(lyrics)
  return found.some((f) => f.kind === 'swearing') ? 'yes' : found.length ? 'maybe' : 'no'
}
