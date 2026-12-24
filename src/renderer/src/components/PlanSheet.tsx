import { useState } from 'react'
import { newNote, noteTitle, quoteFrom, wordCount, type IdeaNote } from '@shared/notes'
import { applyIdea, canLayOut, planSeconds, type IdeaOption, type PlanAnswer, type PlanDraft } from '@shared/planSong'
import type { IdeaSection, SongIdea } from '@shared/planner'
import { kindOf, layout, nextName, type Project } from '@shared/project'
import { describeSong } from '@shared/songwriter'
import { progressText, useAiProgress } from '../hooks/useComposer'
import { useSongJob } from '../hooks/useSongJob'
import { useStudio } from '../hooks/studio'
import { api } from '../lib/api'
import { clock } from '../lib/format'
import { linkNotes, saveNote } from '../lib/notebook'
import { CloseIcon } from './Icons'
import { Popover } from './Popover'

/** A plan being worked on: what was suggested, and what the musician has made of it. */
interface Sheet extends PlanDraft {
  title: string
  hook: string
  /** Notes it was made from. */
  notes: string[]
}

const PARTS = ['Intro', 'Verse', 'Pre-Chorus', 'Chorus', 'Bridge', 'Break', 'Outro']
const part = (name: string, bars = 8): IdeaSection => ({ name, bars, says: '', lines: [] })
const EMPTY: PlanDraft = { message: '', theme: '', pointOfView: '', mood: '', titles: [], hooks: [], sections: [], sources: [], questions: [] }

const sheetOf = (idea: SongIdea): Sheet => ({
  ...EMPTY, theme: idea.theme, pointOfView: idea.pointOfView ?? '', mood: idea.mood ?? '', title: idea.title ?? '', hook: idea.hook ?? '',
  // A hook that was Riff's idea stays marked as one.
  hooks: idea.hook && !idea.hookMine ? [{ text: idea.hook }] : [],
  sections: idea.sections ?? [], sources: (idea.quotes ?? []).map((q) => ({ ...q, use: '' })), notes: idea.notes ?? []
})

const byHand = (p: Project, notes: string[]): Sheet => ({
  ...EMPTY, title: p.title === 'Untitled' ? '' : p.title, hook: '', notes,
  // A song that has its parts already is planned around those.
  sections: !canLayOut(p) && p.slots.length > 1 ? layout(p).map(({ section }) => part(section.name, section.bars)) : [part('Intro', 4), part('Verse 1'), part('Chorus'), part('Verse 2'), part('Chorus'), part('Bridge'), part('Chorus')]
})

interface Props {
  notes: IdeaNote[]
  picked: string[]
  onPick: (ids: string[]) => void
}

/** From picked notes to a plan: what the song is about, its hook, and what each part says. */
export function PlanSheet({ notes, picked, onPick }: Props) {
  const { project, latest, edit, flash, withAi, composer, setTab } = useStudio()
  const { busy, error, result: sheet, run, set } = useSongJob<Sheet>('plan', project.id)
  const progress = useAiProgress('planSong', busy)
  const [wish, setWish] = useState('')
  const chosen = notes.filter((n) => picked.includes(n.id))
  const withWords = chosen.filter((n) => n.text.trim())
  const words = withWords.reduce((n, x) => n + wordCount(x.text), 0)

  const plan = (answers: PlanAnswer[] = []) => withAi(() => {
    const p = latest.current
    const from = withWords.map(({ id, text }) => ({ id, text }))
    if (answers.length) {
      // What they answer is worth keeping, and can be quoted like any other note.
      const note = newNote(answers.map((a) => a.answer).join('\n'))
      from.push({ id: note.id, text: note.text })
      void saveNote(note)
      onPick([...picked, note.id])
    }
    void run(async () => {
      const res = await api.ai('planSong', {
        notes: from, wish, answers, lyrics: p.lyrics, music: canLayOut(p) ? '' : describeSong({ ...p, idea: undefined })
      })
      if (!res.ok) return res
      const { plan } = res
      // A title the musician gave the song outranks the suggestions.
      const title = p.title !== 'Untitled' ? p.title : (plan.titles[0]?.text ?? '')
      return { ok: true, result: { ...plan, title, hook: plan.hooks[0]?.text ?? '', notes: from.map((n) => n.id) } }
    })
  })

  const use = () => {
    if (!sheet) return
    const texts = notes.filter((n) => sheet.notes.includes(n.id))
    const hook = quoteFrom(sheet.hook, texts)
    const idea: SongIdea = {
      theme: sheet.theme.trim(), pointOfView: sheet.pointOfView.trim(), mood: sheet.mood.trim(), title: sheet.title.trim(),
      hook: sheet.hook.trim(), ...(hook || !sheet.hooks.some((h) => h.text === sheet.hook) ? { hookMine: true } : {}),
      sections: sheet.sections.filter((s) => s.name.trim()).map((s) => ({ ...s, name: s.name.trim() })),
      quotes: sheet.sources.map(({ text, note }) => ({ text, note })), notes: sheet.notes
    }
    const laid = canLayOut(latest.current) && !!idea.sections?.length
    edit((p) => applyIdea(p, idea))
    void linkNotes(sheet.notes, project.id)
    set(null)
    flash(laid ? 'Your plan is saved, and the song has its parts and a lyric sheet to fill in.' : 'Your plan is saved with the song.')
  }

  if (busy) {
    return (
      <section className="nb-plan" aria-label="The plan">
        <p className="nb-busy"><span className="spinner" /> {progressText(progress, 'Reading your notes')}
          <button className="link" onClick={() => api.cancelAi('planSong')}>Cancel</button></p>
      </section>
    )
  }

  if (sheet) {
    return <PlanEditor sheet={sheet} notes={notes} bpm={project.bpm} error={error} fresh={canLayOut(project)} onChange={set} onUse={use} onAgain={plan} onDiscard={() => set(null)} />
  }

  const { idea } = project
  return (
    <section className="nb-plan" aria-label="The plan">
      <h3>{idea ? 'The plan' : 'Plan a song'}</h3>
      {idea && <PlanView idea={idea} onChange={() => set(sheetOf(idea))} />}
      {idea && canLayOut(project) && (
        <div className="nb-row">
          <button className="primary" disabled={composer.busy} onClick={() => withAi(() => {
            setTab('arrange')
            void composer.send('Write the music for the song I planned.')
          })}>Write the music for it</button>
          <span className="muted">Or fill in the lyrics below first.</span>
        </div>
      )}
      {(!idea || picked.some((id) => !idea.notes?.includes(id))) && (
        <>
          {chosen.length ? (
            <ul className="nb-chosen">
              {chosen.map((n) => (
                <li key={n.id}>
                  <span>{noteTitle(n)}</span>
                  <button className="link" aria-label={`Leave out “${noteTitle(n)}”`} onClick={() => onPick(picked.filter((x) => x !== n.id))}><CloseIcon /></button>
                </li>
              ))}
            </ul>
          ) : (
            <p>{notes.length ? 'Tick the notes this song should grow from. Two or three good ones are plenty.' : 'Once you have some notes, tick the ones this song should grow from.'} You get a theme, titles, hooks and a shape for the song, each tied to the words it came from.</p>
          )}
          {chosen.length > withWords.length && <p className="muted">A voice memo needs a few written words before it can go into a plan. Open it and say what it is.</p>}
          <label className="nb-field">
            Anything it should be? <span className="muted">You can leave this empty.</span>
            <input value={wish} placeholder="A slow one for my dad, sung to him" onChange={(e) => setWish(e.target.value)} />
          </label>
          {error && <p className="error-text" role="alert">{error}</p>}
          <div className="nb-row">
            <button className="primary" disabled={!withWords.length && !wish.trim()} onClick={() => plan()}>
              {withWords.length ? `Plan a song from ${withWords.length === 1 ? 'this note' : `these ${withWords.length} notes`}` : 'Plan a song'}
            </button>
            <button onClick={() => set(byHand(project, picked))}>Plan it myself</button>
          </div>
          {words > 9000 && <p className="muted">That is a lot of notes. The end of the longest ones may be left out, so pick fewer if you can.</p>}
        </>
      )}
    </section>
  )
}

function PlanView({ idea, onChange }: { idea: SongIdea; onChange: () => void }) {
  return (
    <div className="nb-view">
      {idea.title && <p className="nb-view-title">{idea.title}</p>}
      {idea.theme && <p>{idea.theme}</p>}
      {idea.hook && <p><span className={`draft-line ${idea.hookMine ? 'mine' : 'new'}`}>{idea.hook}</span></p>}
      {(idea.pointOfView || idea.mood) && <p className="muted">{[idea.pointOfView, idea.mood].filter(Boolean).join('. ')}</p>}
      {!!idea.sections?.length && (
        <ol className="nb-shape">
          {idea.sections.map((s, i) => <li key={i}><b>{s.name}</b> {s.says}</li>)}
        </ol>
      )}
      <button onClick={onChange}>Change the plan</button>
    </div>
  )
}

interface EditorProps {
  sheet: Sheet
  notes: IdeaNote[]
  bpm: number
  error: string
  /** The song has no music yet, so using the plan lays out its parts. */
  fresh: boolean
  onChange: (s: Sheet) => void
  onUse: () => void
  onAgain: (answers?: PlanAnswer[]) => void
  onDiscard: () => void
}

function PlanEditor({ sheet, notes, bpm, error, fresh, onChange, onUse, onAgain, onDiscard }: EditorProps) {
  const [answers, setAnswers] = useState<string[]>([])
  const change = (patch: Partial<Sheet>) => onChange({ ...sheet, ...patch })
  const setPart = (i: number, patch: Partial<IdeaSection> | null) =>
    change({ sections: patch ? sheet.sections.map((s, j) => (j === i ? { ...s, ...patch } : s)) : sheet.sections.filter((_, j) => j !== i) })
  const move = (i: number, by: number) => {
    const list = [...sheet.sections]
    list.splice(i + by, 0, ...list.splice(i, 1))
    change({ sections: list })
  }
  const titleOf = (id: string) => {
    const n = notes.find((x) => x.id === id)
    return n ? noteTitle(n) : 'a note you deleted'
  }
  const given = sheet.questions.flatMap((question, i) => (answers[i]?.trim() ? [{ question, answer: answers[i].trim() }] : []))
  const suggested = sheet.titles.length > 0
  const seconds = planSeconds(sheet.sections, bpm)

  return (
    <section className="nb-plan nb-sheet" aria-label="The plan">
      <div className="nb-row">
        <h3>{suggested ? 'A plan to pull apart' : 'Your plan'}</h3>
        <span className="spacer" />
        {suggested && <span className="legend"><span className="sw new" /> Riff’s idea <span className="sw mine" /> Your words</span>}
      </div>
      {sheet.message && <p>{sheet.message}</p>}

      {sheet.questions.length > 0 && (
        <div className="nb-ask">
          {sheet.questions.map((q, i) => (
            <label key={q} className="nb-field">
              {q}
              <input value={answers[i] ?? ''} onChange={(e) => setAnswers((a) => { const next = [...a]; next[i] = e.target.value; return next })} />
            </label>
          ))}
          <button disabled={!given.length} onClick={() => onAgain(given)}>Plan it again with my answers</button>
        </div>
      )}

      <label className="nb-field">
        Title
        <input className="nb-title-input" value={sheet.title} placeholder="Not sure yet" maxLength={80} onChange={(e) => change({ title: e.target.value })} />
      </label>
      <Options label="Titles to choose from" options={sheet.titles} value={sheet.title} titleOf={titleOf} onPick={(title) => change({ title })} />

      <label className="nb-field">
        Hook <span className="muted">The line people leave singing.</span>
        <input value={sheet.hook} placeholder="A short line that can come back" maxLength={300} onChange={(e) => change({ hook: e.target.value })} />
      </label>
      <Options label="Hooks to choose from" options={sheet.hooks} value={sheet.hook} titleOf={titleOf} onPick={(hook) => change({ hook })} />

      <label className="nb-field">
        What it is about
        <textarea rows={3} value={sheet.theme} placeholder="In a sentence or two" onChange={(e) => change({ theme: e.target.value })} />
      </label>
      <div className="nb-pair">
        <label className="nb-field">Who is singing to whom<input value={sheet.pointOfView} placeholder="I, to you" onChange={(e) => change({ pointOfView: e.target.value })} /></label>
        <label className="nb-field">Mood<input value={sheet.mood} placeholder="Tired but warm" onChange={(e) => change({ mood: e.target.value })} /></label>
      </div>

      <div className="nb-row">
        <h4>The parts</h4>
        {sheet.sections.length > 0 && <span className="muted">{fresh ? `About ${clock(seconds)} at ${bpm} BPM` : 'Your song keeps the parts it has. These guide the lyrics.'}</span>}
      </div>
      <ol className="nb-parts">
        {sheet.sections.map((s, i) => {
          // A chorus that returns is planned once.
          const first = sheet.sections.findIndex((x) => x.name.toLowerCase() === s.name.toLowerCase())
          return (
            <li key={i} className={`${kindOf(s.name)}${first < i ? ' again' : ''}`}>
              <div className="nb-part-head">
                <input value={s.name} aria-label={`Name of part ${i + 1}`} maxLength={40} onChange={(e) => setPart(i, { name: e.target.value })} />
                {first < i ? <span className="muted">again</span> : (
                  <select value={s.bars} aria-label={`Length of ${s.name}`} onChange={(e) => change({ sections: sheet.sections.map((x) => (x.name.toLowerCase() === s.name.toLowerCase() ? { ...x, bars: +e.target.value } : x)) })}>
                    {[...new Set([2, 4, 8, 12, 16, s.bars])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n} bars</option>)}
                  </select>
                )}
                <span className="spacer" />
                <button className="link" disabled={!i} onClick={() => move(i, -1)} aria-label={`Move ${s.name} earlier`}>Up</button>
                <button className="link" disabled={i === sheet.sections.length - 1} onClick={() => move(i, 1)} aria-label={`Move ${s.name} later`}>Down</button>
                <button className="link" onClick={() => setPart(i, null)} aria-label={`Remove ${s.name}`}><CloseIcon /></button>
              </div>
              {first === i && (
                <textarea rows={2} value={s.says} aria-label={`What ${s.name} says`} placeholder="What does it tell the listener?" onChange={(e) => setPart(i, { says: e.target.value })} />
              )}
              {s.lines.map((l) => (
                <p key={l} className="nb-line">
                  <span className="draft-line mine">{l}</span>
                  <button className="link" onClick={() => setPart(i, { lines: s.lines.filter((x) => x !== l) })} aria-label={`Leave out “${l}”`}><CloseIcon /></button>
                </p>
              ))}
            </li>
          )
        })}
      </ol>
      <Popover label="Add a part">
        {(close) => (
          <div className="menu short">
            {PARTS.map((name) => (
              <button key={name} onClick={() => {
                close()
                const taken = sheet.sections.map((s) => s.name)
                const repeats = ['chorus', 'pre-chorus'].includes(kindOf(name))
                const twin = repeats ? sheet.sections.find((s) => kindOf(s.name) === kindOf(name)) : undefined
                const clash = taken.some((t) => t.toLowerCase() === name.toLowerCase() || t.toLowerCase() === `${name} 1`.toLowerCase())
                change({ sections: [...sheet.sections, twin ? { ...twin, lines: [] } : part(clash ? nextName(name, taken) : name, ['Verse', 'Chorus', 'Bridge'].includes(name) ? 8 : 4)] })
              }}><strong>{name}</strong></button>
            ))}
          </div>
        )}
      </Popover>

      {sheet.sources.length > 0 && (
        <>
          <h4>What it took from your notes</h4>
          <ul className="nb-sources">
            {sheet.sources.map((s) => (
              <li key={s.text}><span className="draft-line mine">{s.text}</span> <span className="muted">{s.use ? `${s.use}. ` : ''}From “{titleOf(s.note)}”.</span></li>
            ))}
          </ul>
        </>
      )}

      {error && <p className="error-text" role="alert">{error}</p>}
      <div className="nb-row nb-end">
        <button onClick={onDiscard}>Discard</button>
        {suggested && <button onClick={() => onAgain(given)}>Try again</button>}
        <span className="spacer" />
        <button className="primary" disabled={!sheet.theme.trim() && !sheet.title.trim() && !sheet.hook.trim() && !sheet.sections.length} onClick={onUse}>Use this plan</button>
      </div>
    </section>
  )
}

function Options({ label, options, value, titleOf, onPick }: { label: string; options: IdeaOption[]; value: string; titleOf: (id: string) => string; onPick: (text: string) => void }) {
  if (!options.length) return null
  return (
    <div className="nb-options" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.text} aria-pressed={o.text === value} className={o.text === value ? 'on' : ''} title={o.note ? `Your words, from “${titleOf(o.note)}”` : 'Suggested by the AI'} onClick={() => onPick(o.text)}>
          <span className={`draft-line ${o.note ? 'mine' : 'new'}`}>{o.text}</span>
        </button>
      ))}
    </div>
  )
}
