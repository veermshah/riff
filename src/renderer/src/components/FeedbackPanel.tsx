import { useEffect, useMemo, useRef, useState } from 'react'
import { AI_NAMES } from '@shared/chatgpt'
import type { Facts } from '@shared/feedback'
import { applyFix, checkFix, fixLabel, writes, type Fix } from '@shared/fixes'
import { kindOf, stepSeconds, type Project } from '@shared/project'
import { placeName, readings, type Reading, type Topic } from '@shared/readings'
import type { Review } from '@shared/review'
import { progressText, useAiProgress } from '../hooks/useComposer'
import { useSongJob } from '../hooks/useSongJob'
import { useStudio } from '../hooks/studio'
import { api } from '../lib/api'
import { clock } from '../lib/format'
import { measureSong } from '../lib/measure'
import { PlayIcon } from './Icons'
import '../styles/feedback.css'

const TOPICS: [Topic, string][] = [['voice', 'Your singing'], ['mix', 'The mix'], ['shape', 'The shape of the song'], ['words', 'The words']]

/** What was measured, and the song it was measured on. */
interface Measured {
  facts: Facts
  of: Project
}

const sameSong = (a: Project, b: Project) => a === b || (['bpm', 'key', 'swing', 'lyrics', 'sections', 'slots', 'parts', 'lanes', 'bandMuted', 'master'] as const).every((k) => a[k] === b[k])

/** What works in the song and what to fix, shown in the Mix tab. */
export function FeedbackPanel() {
  const { project, latest, takes, settings, recorder, working, work, withAi, openSettings } = useStudio()
  const measured = useSongJob<Measured>('facts', project.id)
  const review = useSongJob<Review>('review', project.id)
  const progress = useAiProgress('reviewSong', review.busy)

  const facts = measured.result?.facts
  const of = measured.result?.of
  const list = useMemo(() => (facts && of ? readings(facts, of) : []), [facts, of])
  const blank = !project.parts.length && !project.lanes.length && !project.lyrics.trim()
  const ai = settings.ai && AI_NAMES[settings.ai]

  const ask = ({ of, facts }: Measured) => withAi(() => void review.run(async () => {
    const res = await api.ai('reviewSong', { project: of, facts })
    return res.ok ? { ok: true, result: res.review } : res
  }))

  const start = () => work('Measuring your song…', async (control) => {
    const of = latest.current
    const facts = await measureSong(of, takes.buffers, control)
    measured.set({ facts, of })
    review.set(null)
    if (ai) ask({ facts, of })
  }, true)

  return (
    <section className="feedback" aria-label="Feedback">
      <header className="fb-head">
        <h2>Feedback</h2>
        <p>Riff measures your singing, the mix, the shape of the song and the words. {ai ?? 'An AI'} then reads those numbers and your lyrics and says what to work on. It can’t hear the song, so where you disagree, trust your ears.</p>
        <button className={facts ? '' : 'primary'} disabled={!!working || review.busy || blank || recorder.busy} onClick={() => void start()}>{facts ? 'Measure it again' : 'Get feedback'}</button>
      </header>

      {of && !sameSong(of, project) && <p className="fb-note">You have changed the song since this was measured.</p>}
      {review.busy && (
        <p className="fb-busy" role="status"><span className="spinner" /> {progressText(progress, 'Reading the measurements')}
          <button className="link" onClick={() => void api.cancelAi('reviewSong')}>Cancel</button></p>
      )}
      {review.error && <p className="fb-trouble" role="alert">{review.error}</p>}
      {review.result && of && <ReviewView review={review.result} of={of} />}
      {facts && of && !review.busy && !review.result && (
        <p className="fb-note">
          {ai ? 'These are the measurements on their own.' : 'These are the measurements on their own. Connect an AI and it sorts out what matters most.'}
          <button className="link" onClick={() => (ai ? ask({ facts, of }) : openSettings())}>{ai ? `Ask ${ai} what to work on` : 'Open settings'}</button>
        </p>
      )}

      {facts && of && (
        <>
          {facts.sections.length > 1 && <EnergyStrip facts={facts} bpm={of.bpm} />}
          <div className="fb-topics">
            {TOPICS.map(([topic, name]) => {
              const mine = list.filter((r) => r.topic === topic)
              const silent = topic === 'voice' && !mine.length
              return (mine.length > 0 || silent) && (
                <section key={topic}>
                  <h3>{name}</h3>
                  <ul>
                    {mine.map((r) => <li key={r.text} className={`fb-row ${r.kind}`}><p>{r.text}</p><Actions at={r.at} fix={r.fix} of={of} /></li>)}
                    {silent && <li className="fb-row note"><p>There is no singing of yours to measure yet. Record a take, and this is where pitch and timing show up.</p></li>}
                  </ul>
                </section>
              )
            })}
          </div>
          <p className="fb-legend"><span className="good" /> Working <span className="fix" /> Worth a look <span className="note" /> Good to know</p>
        </>
      )}
    </section>
  )
}

function ReviewView({ review, of }: { review: Review; of: Project }) {
  return (
    <div className="fb-review">
      {review.message && <p className="fb-message">{review.message}</p>}
      {review.works.length > 0 && (
        <div>
          <h3>What works</h3>
          <ul className="fb-works">{review.works.map((w) => <li key={w}>{w}</li>)}</ul>
        </div>
      )}
      {review.points.length > 0 && (
        <div>
          <h3>Worth fixing, most important first</h3>
          <ol className="fb-points">
            {review.points.map((x) => (
              <li key={x.title + x.text}>
                <h4>{x.title}</h4>
                <p>{x.text}</p>
                {x.fix?.do === 'words' && (
                  <dl className="fb-lines">
                    {x.fix.lines.map((l) => <div key={l.from}><dt>{l.from}</dt><dd><span className="draft-line new">{l.to}</span></dd></div>)}
                  </dl>
                )}
                <Actions at={x.at} fix={x.fix} of={of} />
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  )
}

/** Go and listen, or have it fixed. */
function Actions({ at, fix, of }: { at?: number; fix?: Reading['fix']; of: Project }) {
  const { project, latest, edit, history, player, composer, settings, withAi, flash } = useStudio()
  /** What became of the fix: asked of the composer, written by it, or the song just before and after it. */
  const [state, setState] = useState<'asked' | 'written' | { before: Project; after: Project } | null>(null)
  const before = useRef<Project | null>(null)
  useEffect(() => {
    if (!before.current || before.current === project) return
    setState({ before: before.current, after: project })
    before.current = null
  }, [project])
  if (at === undefined && !fix) return null

  const listen = () => {
    // From the bar before, to hear it coming.
    const from = Math.max(0, Math.floor(at! / 16) * 16 - 16)
    player.setRegion(null)
    player.setLooping(false)
    player.jump(from)
    if (!player.playing) void player.play({ from, loop: null })
  }

  const usable = fix && checkFix(fix, project)
  const job = usable && writes(usable, project)
  const go = (f: Fix) => {
    if (job) {
      return withAi(() => {
        setState('asked')
        flash('It goes into the song as soon as it is written. Undo takes it back.')
        void composer.send(job.prompt, job.section ? { section: job.section } : {}).then((ok) => setState(ok ? 'written' : null))
      })
    }
    // Checked once more against the song as it is this very moment.
    if (applyFix(latest.current, f) === latest.current) return flash('That can’t be done to the song as it is now.')
    before.current = project
    edit((p) => applyFix(p, f, settings.ai ? AI_NAMES[settings.ai] : undefined))
  }

  // Undone, by whichever button, means it can be done again.
  const done = state && !(typeof state === 'object' && state.before === project)
  return (
    <div className="fb-actions">
      {at !== undefined && <button onClick={listen} title="Play from the bar before"><PlayIcon /> {placeName(of, at).replace(/, bar \d+/, '')}</button>}
      {fix && done ? (
        <span className="fb-done" role="status">
          {state === 'asked' ? 'Writing it…' : state === 'written' ? 'Written' : 'Done'}
          {typeof state === 'object' && state?.after === project && history.canUndo && <button className="link" onClick={history.undo}>Undo</button>}
        </span>
      ) : usable && (
        <button className="fb-fix" disabled={!!job && composer.busy} onClick={() => go(usable)}>{fixLabel(usable, project)}</button>
      )}
    </div>
  )
}

/** How loud each part of the song is, in the inks the parts have everywhere else, and how the voice sits in it. */
function EnergyStrip({ facts, bpm }: { facts: Facts; bpm: number }) {
  const { player, project } = useStudio()
  const list = facts.sections
  const loud = list.map((s) => s.loudness).filter((l) => l > -60)
  if (loud.length < 2) return null
  const [lo, hi] = [Math.min(...loud), Math.max(...loud)]
  // At least 9 dB from bottom to top, so small differences look small.
  const span = Math.max(9, hi - lo + 2)
  const step = stepSeconds(bpm)
  return (
    <figure className="fb-energy">
      <figcaption>Loudness through the song{facts.voice !== null && '. Under each part: your voice over (+) or under (−) the band'}</figcaption>
      <div className="fb-bars">
        {list.map((s) => {
          const silent = s.loudness <= -60
          const voice = s.voice === undefined ? '' : `${s.voice < -0.5 ? '−' : '+'}${Math.abs(Math.round(s.voice))} dB`
          return (
            <button
              key={s.slot}
              style={{ flexGrow: s.to - s.from }}
              disabled={!project.slots.some((x) => x.id === s.slot)}
              onClick={() => player.select(s.slot)}
              title={`${s.name} at ${clock(s.from * step)}: ${silent ? 'silent' : `${s.loudness.toFixed(1)} LUFS before mastering`}${voice && `, voice ${voice} against the band`}`}
            >
              <span className="fb-bar-box"><span className={`fb-bar ${kindOf(s.name)}`} style={{ height: silent ? 0 : `${Math.max(6, 100 * (1 - (hi - s.loudness) / span))}%` }} /></span>
              <span className="fb-bar-name">{s.name}</span>
              <span className="fb-bar-voice">{voice}</span>
            </button>
          )
        })}
      </div>
    </figure>
  )
}
