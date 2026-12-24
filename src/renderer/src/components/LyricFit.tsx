import { useMemo } from 'react'
import type { Project } from '@shared/project'
import { isFast, lyricRoom, singPlan } from '@shared/singPlan'
import '../styles/singalong.css'

interface Props {
  project: Project
  busy: boolean
  /** Null without an AI to ask. */
  onEasier: ((lines: string[]) => void) | null
  onPractise: () => void
}

/** Whether there is time to sing the words, line by line, and how much room there is for more. */
export function LyricFit({ project, busy, onEasier, onPractise }: Props) {
  const plan = useMemo(() => singPlan(project), [project])
  const room = useMemo(() => lyricRoom(project).filter((r) => !r.quiet && r.bars >= 4), [project])
  // A chorus comes back with the same words; say it once.
  const lines = [...new Map(plan.map((l) => [l.text, l])).values()]
  const fast = lines.filter(isFast)

  if (!lines.length) {
    if (!room.length) return null
    return (
      <p className="lyric-fit">
        Room in this song: {room.slice(0, 4).map((r) => {
          const n = r.lines.length
          const each = Math.round(r.lines.reduce((a, l) => a + l.ideal, 0) / n)
          return `${r.section}, ${n} line${n === 1 ? '' : 's'} of about ${each} syllables`
        }).join('; ')}.
      </p>
    )
  }
  return (
    <div className="lyric-fit">
      {fast.length ? (
        <>
          <p><b>{fast.length === 1 ? 'One line is' : `${fast.length} lines are`} fast to sing</b> at {project.bpm} BPM:</p>
          <ul>
            {fast.slice(0, 4).map((l) => <li key={l.text}>“{l.text}” has {l.syllables.length} syllables where about {l.room} fit.</li>)}
            {fast.length > 4 && <li>and {fast.length - 4} more</li>}
          </ul>
        </>
      ) : <p>Every line has time to be sung at {project.bpm} BPM.</p>}
      <div className="lyric-fit-do">
        {fast.length > 0 && onEasier && <button className="primary" disabled={busy} onClick={() => onEasier(fast.map((l) => l.text))}>Make {fast.length === 1 ? 'it' : 'them'} easier to sing</button>}
        <button onClick={onPractise} title="Shows each word when it is sung">Practise the words</button>
      </div>
    </div>
  )
}
