import { STEPS_PER_BAR } from './song'
import { flatten, kindOf, layout, type Project } from './project'
import { vocalMelody } from './vocals/tune'

export interface TimedLine {
  text: string
  /** Steps on the song's timeline. */
  from: number
  to: number
  /** Which slot it is sung in. */
  slot: string
}

interface Block {
  label: string
  lines: string[]
}

/** Split lyrics at their [Section] headers. */
export function lyricBlocks(lyrics: string): Block[] {
  const out: Block[] = []
  for (const raw of lyrics.split('\n')) {
    const line = raw.trim()
    const head = /^\[(.+)\]$/.exec(line)
    if (head) out.push({ label: head[1].trim(), lines: [] })
    else if (line) {
      if (!out.length) out.push({ label: '', lines: [] })
      out.at(-1)!.lines.push(line)
    }
  }
  return out.filter((b) => b.lines.length || b.label)
}

/** Rough syllable count, enough to share a melody out between lines. */
export const syllables = (line: string) =>
  line.split(/\s+/).reduce((n, w) => n + Math.max(/[\p{L}\p{N}]/u.test(w) ? 1 : 0, (w.toLowerCase().replace(/e\b/, '').match(/[aeiouy\u00e0-\u00ff]+/g) ?? []).length), 0)

/** Which lyrics belong to which place on the timeline. A chorus that returns uses the same words again. */
export function lyricsBySlot(p: Project): Map<string, string[]> {
  const blocks = lyricBlocks(p.lyrics)
  const out = new Map<string, string[]>()
  const used = new Set<Block>()
  const bySection = new Map<string, Block>()
  for (const { slot, section } of layout(p)) {
    const kind = kindOf(section.name)
    const named = blocks.filter((b) => b.label.toLowerCase() === section.name.toLowerCase())
    const alike = blocks.filter((b) => b.label && kindOf(b.label) === kind && kind !== 'other')
    const sameWords = kind === 'chorus' || kind === 'pre-chorus'
    const block =
      named.find((b) => !used.has(b)) ??
      bySection.get(section.id) ??
      alike.find((b) => !used.has(b)) ??
      named[0] ??
      (sameWords ? alike.at(-1) : undefined) ??
      // Lyrics without headers go to the first place somebody would sing.
      (blocks.length === 1 && !blocks[0].label && !used.has(blocks[0]) && (kind === 'verse' || p.slots.length === 1) ? blocks[0] : undefined)
    if (!block) continue
    used.add(block)
    bySection.set(section.id, block)
    // "[Chorus]" on its own means "the chorus again"; a "[Verse 2]" on its own is still to be written.
    const again = (b: Block) => b.lines.length > 0 && (sameWords ? kindOf(b.label) === kind : b.label.toLowerCase() === block.label.toLowerCase())
    const lines = block.lines.length ? block.lines : (blocks.find(again)?.lines ?? [])
    if (lines.length) out.set(slot.id, lines)
  }
  return out
}

/** When each line is sung: on the guide melody where there is one, otherwise spread over its section. */
export function timeLyrics(p: Project): TimedLine[] {
  const melody = vocalMelody(flatten(p))
  const words = lyricsBySlot(p)
  const out: TimedLine[] = []
  for (const { slot, from, to } of layout(p)) {
    const lines = words.get(slot.id)
    if (!lines) continue
    const notes = melody.filter((n) => n.start >= from && n.start < to).sort((a, b) => a.start - b.start)
    const counts = lines.map((l) => Math.max(1, syllables(l)))
    const total = counts.reduce((a, b) => a + b, 0)
    if (notes.length >= lines.length) {
      let at = 0
      lines.forEach((text, i) => {
        const first = notes[Math.min(notes.length - 1, Math.round((at / total) * notes.length))]
        at += counts[i]
        const last = notes[Math.min(notes.length - 1, Math.max(0, Math.round((at / total) * notes.length) - 1))]
        out.push({ text, slot: slot.id, from: first.start, to: Math.max(first.start + 1, last.start + last.length) })
      })
    } else {
      // Lines tend to fill whole bars, so give each the same share.
      const each = (to - from) / lines.length
      const step = each >= STEPS_PER_BAR ? Math.floor(each / STEPS_PER_BAR) * STEPS_PER_BAR : each
      lines.forEach((text, i) => out.push({ text, slot: slot.id, from: from + i * step, to: from + (i + 1) * step }))
    }
  }
  return out
}
