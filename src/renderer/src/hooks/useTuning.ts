import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { flatten, type Project, type Take } from '@shared/project'
import { AS_RECORDED, contextFor, judge, recipeFor } from '@shared/vocals/recipe'
import { vocalMelody } from '@shared/vocals/tune'
import { syncVoices } from '@shared/voiceLanes'
import { getAudio, getExtra, putExtra } from '../lib/audioStore'
import { LostRecording, tuneTake } from '../lib/vocals'
import type { StoredAudio } from '../lib/audio'
import type { Edit } from './useProject'
import type { Takes } from './useTakes'

const allTakes = (p: Project) => p.lanes.flatMap((l) => l.takes)

const orderFor = (p: Project, take: Take) => {
  const source = take.kind === 'derived' ? allTakes(p).find((t) => t.id === take.from!.take)! : take
  return { take: source.id, ctx: contextFor(p, source), tune: source.tune, edits: source.edits, ...(take.from ? { part: take.from.part } : {}) }
}

/**
 * Keeps the sound of every take true to its settings. Nothing asks for a take
 * to be tuned: whenever settings, notes, melody or key say something else than
 * what the sound was made with, it is made again. That covers sliders, undo
 * and redo, rewritten melodies and opening a song alike.
 */
export function useTuning({ project, latest, edit, takes, flash }: { project: Project; latest: React.RefObject<Project>; edit: Edit; takes: Takes; flash: (msg: string) => void }) {
  const [work, setWork] = useState<{ text: string; take?: string }>({ text: '' })
  /** What each take's sound was made with; undefined when that was never written down. */
  const madeWith = useRef(new Map<string, string | undefined>())
  const lost = useRef(new Set<string>())
  const running = useRef<Promise<void> | null>(null)
  const takesRef = useRef(takes)
  takesRef.current = takes

  const remember = useCallback(async (id: string, recipe: string) => {
    madeWith.current.set(id, recipe)
    await putExtra(id, 'recipe', recipe)
  }, [])

  /** Process a take that isn't in the song yet, such as a fresh recording. If that fails, the recording itself is what you hear. */
  const process = useCallback(async (take: Take, raw: StoredAudio): Promise<{ audio: StoredAudio; keep: () => Promise<void> }> => {
    const p = latest.current
    const recipe = recipeFor(p, take) ?? AS_RECORDED
    try {
      return { audio: await tuneTake(orderFor(p, take), undefined, raw), keep: () => remember(take.id, recipe) }
    } catch (err) {
      console.error(err)
      return { audio: raw, keep: () => remember(take.id, AS_RECORDED) }
    }
  }, [latest, remember])

  // Doubles and harmonies follow their lead. Not a step of its own to undo: the change that caused it is.
  useEffect(() => {
    if (syncVoices(project) !== project) edit(syncVoices, false)
  }, [project, edit])

  const wanted = useMemo(() => {
    const list = allTakes(project).filter((t) => t.kind === 'recorded' || t.kind === 'derived')
    const melody = list.length ? vocalMelody(flatten(project)) : []
    return new Map(list.map((t) => [t.id, recipeFor(project, t, melody)]))
  }, [project])

  const next = useCallback(async (): Promise<Take | null> => {
    const p = latest.current
    const heard = new Set(p.lanes.flatMap((l) => l.clips.map((c) => c.take)))
    const melody = vocalMelody(flatten(p))
    // What can be heard comes first.
    for (const t of allTakes(p).sort((a, b) => +heard.has(b.id) - +heard.has(a.id))) {
      const recipe = recipeFor(p, t, melody)
      if (recipe === null) continue
      if (!madeWith.current.has(t.id)) madeWith.current.set(t.id, (await getExtra<string>(t.id, 'recipe')) ?? undefined)
      if (lost.current.has(`${t.id} ${recipe}`)) continue
      const known = madeWith.current.get(t.id)
      const verdict = judge(recipe, known, known === undefined && !!(await getAudio(t.id, 'out')))
      if (verdict === 'adopt') await remember(t.id, recipe)
      if (verdict === 'make') return t
    }
    return null
  }, [latest, remember])

  const catchUp = useCallback(async () => {
    try {
      for (let take = await next(); take; take = await next()) {
        const { id } = take
        const p = latest.current
        const recipe = recipeFor(p, take)!
        const text = take.kind === 'derived' ? 'Making the voice…' : 'Tuning…'
        setWork({ text, take: id })
        const since = performance.now()
        try {
          const audio = await tuneTake(orderFor(p, take), (d) => { if (performance.now() - since > 700) setWork({ text: `${text} ${Math.round(d * 100)}%`, take: id }) })
          // Changed or deleted meanwhile: this sound is nobody's any more.
          const now = allTakes(latest.current).find((t) => t.id === id)
          if (!now || recipeFor(latest.current, now) !== recipe) continue
          madeWith.current.set(id, recipe)
          await takesRef.current.setTake(id, audio)
          await remember(id, recipe)
        } catch (err) {
          lost.current.add(`${id} ${recipe}`)
          // With none of its sound on this computer the track says so already, and nobody asked for tuning.
          if (err instanceof LostRecording && !(await getAudio(id, 'out'))) continue
          flash(err instanceof LostRecording ? err.message : `This take could not be tuned (${err instanceof Error ? err.message : err}).`)
        }
      }
    } finally {
      running.current = null
      setWork({ text: '' })
    }
  }, [flash, latest, next, remember])
  const run = useCallback(() => (running.current ??= catchUp()), [catchUp])

  useEffect(() => {
    if (!wanted.size) return
    // Wait for sliders to settle. Exports wait for this too.
    let done = () => {}
    takesRef.current.wait(new Promise<void>((resolve) => { done = resolve }))
    const timer = window.setTimeout(() => void run().finally(done), 220)
    return () => {
      window.clearTimeout(timer)
      done()
    }
  }, [wanted, run])

  return { work, process }
}
