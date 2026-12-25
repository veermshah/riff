import { useMemo, useState } from 'react'
import type { Project } from '@shared/project'
import { songFacts } from '@shared/songwriter'
import { sectionsToText, userLines, type LyricSection } from '@shared/lyrics'
import { lyricRoom, misfits } from '@shared/singPlan'
import { countSyllables } from '@shared/syllables'
import { api } from '../lib/api'
import { progressText, useAiProgress } from '../hooks/useComposer'
import { useSongJob } from '../hooks/useSongJob'
import { notesOf } from '../lib/notebook'
import { LyricFit } from './LyricFit'

interface Props {
  project: Project
  canCompose: boolean
  composing: boolean
  onType: (lyrics: string) => void
  onAccept: (lyrics: string) => void
  onSingIt: () => void
  onOpenVocals: () => void
  onOpenSettings: () => void
}

const ACTIONS = [
  { label: 'Finish this verse', prompt: 'Finish the section I am in the middle of (usually the last one). Only that section.' },
  { label: 'Write a chorus', prompt: 'Write a chorus that captures the central idea of what I have so far. Make it short and catchy, with a hook line that repeats.' },
  { label: 'Next section', prompt: 'Write the next section that should come after what I have (e.g. a second verse, pre-chorus or bridge — your call).' },
  { label: 'Complete the song', prompt: 'Complete the whole song around my lines: verses, pre-chorus if it fits, chorus (repeated where it returns), a bridge and an ending.' }
]

const FROM_PLAN = {
  label: 'Write it from my plan',
  prompt: 'Write the whole song from my plan: every part in order under its own header, each saying what the plan gives it, with the chorus built on the hook. Use the specific things in my notes.'
}

const PLACEHOLDER = `[Verse 1]
Streetlights hum a song I almost know
Your jacket still hangs by the door

Write a few lines, then ask for the rest.`

interface Draft {
  sections: LyricSection[]
  message: string
  missing: string[]
  instruction: string
  /** Lines it was asked to make easier to sing. */
  easier?: string[]
  /** The lyrics it was written from. */
  given: string
}

export function LyricsPanel({ project, canCompose, composing, onType, onAccept, onSingIt, onOpenVocals, onOpenSettings }: Props) {
  const [keepMine, setKeepMine] = useState(true)
  const [custom, setCustom] = useState('')
  const { busy, error, result: draft, run: work, set: setDraft } = useSongJob<Draft>('lyrics', project.id)
  const progress = useAiProgress('writeLyrics', busy)

  const room = useMemo(() => lyricRoom(project), [project])
  const long = useMemo(() => new Set((draft ? misfits(draft.sections, room, project.bpm) : []).map((m) => `${m.section}:${m.line}`)), [draft, room, project.bpm])

  const run = (instruction: string, easier?: string[]) => {
    if (busy || !instruction.trim()) return
    const { lyrics, idea } = project
    void work(async () => {
      const res = await api.ai('writeLyrics', { lyrics, instruction, keepMine, easier, song: songFacts(project), room: lyricRoom(project), idea, notes: await notesOf(idea) })
      return res.ok ? { ok: true, result: { sections: res.sections, message: res.message, missing: res.missing, instruction, easier, given: lyrics } } : res
    })
  }

  const hasLines = userLines(project.lyrics).length > 0
  const newCount = draft?.sections.reduce((n, s) => n + s.lines.filter((l) => !l.mine).length, 0) ?? 0

  return (
    <div className="lyrics">
      <section className="lyrics-edit">
        <div className="lyrics-head">
          <h2>Your lyrics</h2>
          <label className="check" title="When on, your lines have to come back word for word">
            <input type="checkbox" checked={keepMine} onChange={(e) => setKeepMine(e.target.checked)} />
            Keep my lines exactly
          </label>
        </div>
        <textarea
          className="lyrics-text"
          value={project.lyrics}
          placeholder={PLACEHOLDER}
          spellCheck
          onChange={(e) => onType(e.target.value)}
        />
        <LyricFit
          project={project}
          busy={busy}
          onEasier={canCompose ? (lines) => run('Make the lines that are too fast easier to sing.', lines) : null}
          onPractise={onOpenVocals}
        />
        {!canCompose ? (
          <div className="lyrics-key">
            Connect an AI to get help with lyrics. <button className="primary" onClick={onOpenSettings}>Open settings</button>
          </div>
        ) : (
          <>
            <div className="chips">
              {[...(project.idea?.sections?.length ? [FROM_PLAN] : []), ...ACTIONS].map((a) => (
                <button key={a.label} className="chip" disabled={busy} onClick={() => run(a.prompt)}>
                  {a.label}
                </button>
              ))}
            </div>
            <form
              className="lyrics-ask"
              onSubmit={(e) => {
                e.preventDefault()
                run(custom)
              }}
            >
              <input
                value={custom}
                placeholder="Or ask for something specific: “a darker second verse about leaving”"
                onChange={(e) => setCustom(e.target.value)}
              />
              <button className="primary" type="submit" disabled={busy || !custom.trim()}>Write</button>
            </form>
          </>
        )}
      </section>

      <section className="lyrics-draft">
        {busy ? (
          <div className="draft-empty">
            <span className="spinner" /> {progressText(progress)}
            <button className="link" onClick={() => api.cancelAi('writeLyrics')}>Cancel</button>
          </div>
        ) : error ? (
          <div className="draft-empty error-text">{error}</div>
        ) : draft ? (
          <>
            <div className="lyrics-head">
              <h2>Draft</h2>
              <span className="muted">{newCount} new line{newCount === 1 ? '' : 's'}</span>
            </div>
            <p className="draft-msg">{draft.message}</p>
            {draft.missing.length > 0 && (
              <p className="draft-warn">
                Heads up: {draft.missing.length} of your lines didn’t come back unchanged ({draft.missing.map((l) => `“${l}”`).join(', ')}).
                Try again, or accept and fix them by hand.
              </p>
            )}
            {draft.given !== project.lyrics && <p className="draft-warn">You have changed your lyrics since this was written. Using it replaces those changes.</p>}
            <div className="draft-body">
              {draft.sections.map((s, i) => (
                <div key={i} className="draft-section">
                  <div className="draft-label">[{s.label}]</div>
                  {s.lines.map((l, j) => (
                    <div key={j} className={`draft-line${l.mine ? ' mine' : ' new'}`}>
                      {l.text}
                      <span className={`beats${long.has(`${i}:${j}`) ? ' fast' : ''}`} title={long.has(`${i}:${j}`) ? 'More syllables than there is time to sing comfortably' : 'Syllables'}>{countSyllables(l.text)}{long.has(`${i}:${j}`) ? ', fast' : ''}</span>
                    </div>
                  ))}
                </div>
              ))}
            </div>
            <div className="draft-actions">
              <span className="legend"><span className="sw new" /> AI <span className="sw mine" /> You</span>
              <span className="spacer" />
              <button onClick={() => setDraft(null)}>Discard</button>
              <button onClick={() => run(draft.instruction, draft.easier)}>Try again</button>
              <button
                className="primary"
                onClick={() => {
                  onAccept(sectionsToText(draft.sections))
                  setDraft(null)
                }}
              >
                {draft.given === project.lyrics ? 'Use these lyrics' : 'Replace my lyrics'}
              </button>
            </div>
          </>
        ) : (
          <div className="draft-empty">
            <p>Write a line or a whole verse, then pick what you want next. It matches your voice, rhyme scheme and syllable counts, and keeps your lines as they are.</p>
            <p className="muted">Lyrics are saved with the song, and the music follows their sections and mood.</p>
            <button disabled={!hasLines || !canCompose || composing} onClick={onSingIt} title="Adds a Vocal track with a melody for your lyrics">
              Write a vocal melody for these lyrics
            </button>
            <button disabled={!hasLines} onClick={onOpenVocals} title="Record yourself singing them">
              Sing these lyrics
            </button>
          </div>
        )}
      </section>
    </div>
  )
}
