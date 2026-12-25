// Turning files into notes: plain text, Markdown and Word documents. A long
// file of ideas is usually many notes, so it is split where the writer did.

import { strFromU8, unzipSync } from 'fflate'
import { MAX_NOTE } from './notes'

export const NOTE_FILES = ['txt', 'md', 'markdown', 'text', 'docx']

const MAX_XML = 40e6

const extOf = (name: string) => /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() ?? ''

/** The words in a file. Throws a message for the person when it can't be read. */
export function readNoteFile(name: string, bytes: Uint8Array): string {
  const zip = bytes[0] === 0x50 && bytes[1] === 0x4b
  const ext = extOf(name)
  if (ext === 'docx' || zip) return tidy(docxText(name, bytes))
  if (['doc', 'rtf', 'pages', 'odt', 'pdf'].includes(ext) || bytes[0] === 0xd0 || strFromU8(bytes.slice(0, 5), true) === '%PDF-' || strFromU8(bytes.slice(0, 5), true) === '{\\rtf') {
    throw new Error(`Riff can't read “${name}”. Save it as Word (.docx) or plain text and import that.`)
  }
  const text = decodeText(bytes)
  if (text.includes('\0')) throw new Error(`“${name}” doesn't look like a text file.`)
  return tidy(text)
}

const tidy = (s: string) => s.replace(/\r\n?/g, '\n').replace(/[\u2028\u000b\u000c]/g, '\n').replace(/\u00a0/g, ' ').replace(/[ \t]+$/gm, '').replace(/^\n+|\n+$/g, '')

function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes)
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    // Text files from older Windows programs.
    return new TextDecoder('windows-1252').decode(bytes)
  }
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const unescapeXml = (s: string) => s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (all, e: string) => {
  if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? all
  const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
})

function docxText(name: string, bytes: Uint8Array): string {
  let xml = ''
  try {
    const files = unzipSync(bytes, { filter: (f) => f.name === 'word/document.xml' && f.originalSize < MAX_XML })
    if (files['word/document.xml']) xml = strFromU8(files['word/document.xml'])
  } catch {
    throw new Error(`“${name}” is damaged. Open it in Word, save it again and try once more.`)
  }
  if (!xml) throw new Error(`“${name}” isn't a Word document Riff can read.`)
  return documentXmlText(xml)
}

/** One line per paragraph, headings marked the way Markdown does. */
export function documentXmlText(xml: string): string {
  const lines: string[] = []
  let line = ''
  let mark = ''
  // Text boxes come twice, once for older versions of Word.
  const tokens = xml.replace(/<mc:Fallback>[\s\S]*?<\/mc:Fallback>/g, '')
    .matchAll(/<w:pStyle\b[^>]*w:val="([^"]*)"|<w:numPr>|<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:(?:br|cr)\b[^>]*>|<\/w:p>|<w:p(?:\s[^>]*)?\/>/g)
  for (const m of tokens) {
    const tag = m[0]
    if (m[1] !== undefined) {
      const level = /^heading(\d)/i.exec(m[1])?.[1]
      if (level || /^title$/i.test(m[1])) mark = `${'#'.repeat(Math.min(6, +(level ?? 1)))} `
    } else if (m[2] !== undefined) line += unescapeXml(m[2])
    else if (tag === '<w:numPr>') mark ||= '- '
    else if (tag.startsWith('<w:tab')) line += '\t'
    else if (tag.startsWith('<w:br') || tag.startsWith('<w:cr')) line += '\n'
    else {
      lines.push(line.trim() ? mark + line.trim() : '')
      line = mark = ''
    }
  }
  return lines.join('\n')
}

// ---------------------------------------------------------------------------
// Splitting
// ---------------------------------------------------------------------------

export type SplitBy = 'dates' | 'headings' | 'lines' | 'gaps' | 'size' | null

export interface Split {
  pieces: string[]
  /** What the file was split at; null when it stayed whole. */
  by: SplitBy
}

const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?'
const DAY = '(?:(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?,?\\s+)?'
const DATE = new RegExp(`^${DAY}(?:\\d{4}[-/.]\\d{1,2}[-/.]\\d{1,2}|\\d{1,2}[-/.]\\d{1,2}[-/.]\\d{2,4}|\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH}(?:,?\\s+\\d{4})?|${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?)(.*)$`, 'i')

/** A line that is there to say when something was written, not a lyric that mentions May 5th. */
export function isDateLine(line: string): boolean {
  const m = DATE.exec(line.replace(/^#{1,6}\s+/, '').replace(/[*_]/g, '').trim())
  return !!m && line.length <= 80 && /^(\s*$|\s*(at\s+)?\d{1,2}[:.]\d{2}|\s*[-–—:|,(])/i.test(m[1])
}

const RULE = /^\s*([-*_=~])(\s*\1){2,}\s*$/
/** "[Chorus]" on a line of its own: the file is a lyric, and its verses belong together. */
const LYRIC_HEADER = /^\s*(\[[^\]]+\]|\(?(verse|chorus|pre-?chorus|bridge|hook|intro|outro)\s*\d*\)?:?)\s*$/im

/** Cut before every line that starts something new. Lines above the first of them stay with it when they are just a title. */
function cutAt(lines: string[], starts: (l: string, i: number) => boolean, drop = false): string[] {
  const pieces: string[][] = [[]]
  lines.forEach((l, i) => {
    if (starts(l, i)) {
      pieces.push([])
      if (drop) return
    }
    pieces.at(-1)!.push(l)
  })
  return pieces.map((p) => p.join('\n').trim()).filter(Boolean)
}

const clean = (pieces: string[]) => pieces.flatMap((p) => (p.length > MAX_NOTE ? bySize(p, MAX_NOTE - 2000) : [p]))

/** Whole paragraphs together, up to about this many characters. */
function bySize(text: string, size: number): string[] {
  const out: string[] = []
  let cur = ''
  for (const block of text.split(/\n{2,}/).flatMap((b) => (b.length > size ? (b.match(new RegExp(`[\\s\\S]{1,${size}}(?=\\s|$)|[\\s\\S]{1,${size}}`, 'g')) ?? []) : [b]))) {
    if (cur && cur.length + block.length > size) {
      out.push(cur)
      cur = ''
    }
    cur += (cur ? '\n\n' : '') + block.trim()
  }
  return [...out, cur].filter(Boolean)
}

/** Split a file of ideas into notes where the writer drew a line: dates, headings, rules, then gaps. */
export function splitNotes(text: string): Split {
  const whole: Split = { pieces: text.trim() ? clean([text.trim()]) : [], by: null }
  const lines = text.split('\n')
  const done = (pieces: string[], by: SplitBy): Split => (pieces.length > 1 ? { pieces: clean(pieces), by } : whole)

  if (lines.filter(isDateLine).length >= 2) return done(cutAt(lines, isDateLine), 'dates')

  const depth = (l: string) => /^(#{1,6})\s+\S/.exec(l)?.[1].length ?? 0
  const counts = [1, 2, 3, 4, 5, 6].map((d) => lines.filter((l) => depth(l) === d).length)
  // The biggest heading that comes more than once: a single one on top is the title of the file.
  const level = counts.findIndex((n) => n >= 2) + 1
  if (level) return done(cutAt(lines, (l) => depth(l) > 0 && depth(l) <= level), 'headings')

  if (lines.some((l) => RULE.test(l))) return done(cutAt(lines, (l) => RULE.test(l), true), 'lines')

  const body = text.trim()
  if (LYRIC_HEADER.test(body)) return whole
  const wide = body.split(/\n\s*\n\s*\n+/).map((p) => p.trim()).filter(Boolean)
  if (wide.length >= 2 && body.length > 300) return done(withTitle(wide), 'gaps')
  const blocks = body.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)
  if (blocks.length < 4 || body.length < 500) return whole
  // Long paragraphs are an essay or a diary, not a list of ideas: keep its thread in larger pieces.
  if (body.length / blocks.length > 400) return body.length > 6000 ? done(bySize(body, 3000), 'size') : whole
  return done(withTitle(blocks), 'gaps')
}

/** A short line on its own is the title of the text after it, unless that is a short line too. */
function withTitle(pieces: string[]): string[] {
  const lone = (p: string | undefined) => p !== undefined && !p.includes('\n') && p.length < 40 && !/[.!?…]$/.test(p)
  const out: string[] = []
  pieces.forEach((p, i) => {
    if (lone(p) && i + 1 < pieces.length && !lone(pieces[i + 1])) return
    out.push(!lone(p) && lone(pieces[i - 1]) ? `${pieces[i - 1]}\n\n${p}` : p)
  })
  return out
}
