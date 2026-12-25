import { kindOf, layout, type Project } from './project'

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
