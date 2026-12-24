import { useEffect, useState } from 'react'
import { aiUse } from '@shared/backing'
import { explicitWords, suggestExplicit } from '@shared/explicit'
import { SOURCES, titleProblem } from '@shared/readiness'
import { GENRES, LANGUAGES, dateAdvice, isIsrc, isUpc, rightsLine, type AiAnswers, type People } from '@shared/release'
import { useStudio } from '../../hooks/studio'
import type { Release } from '../../hooks/useRelease'
import { store } from '../../lib/api'
import { forgetLastPeople, lastPeople } from '../../lib/releaseStore'
import { CloseIcon } from '../Icons'
import { Field, longDate, Out, YesNo } from './bits'

const ARTIST = 'riff.artist'
const NAMES = { routenote: 'RouteNote', soundon: 'SoundOn' }

/** What stores want to know about the song. */
export function Details({ release }: { release: Release }) {
  const { project, edit } = useStudio()
  const { info, set, people, setPeople, now } = release
  const wrong = titleProblem(project.title, info.artist, info.distributor)
  const known = store.get(ARTIST)

  return (
    <div className="rel-details">
      <section>
        <h3>The song</h3>
        <div className="rel-grid">
          <Field label="Title" hint={project.title.trim() && wrong ? wrong.text : undefined}>
            {(a) => <input {...a} value={project.title} maxLength={120} onChange={(e) => edit((p) => ({ ...p, title: e.target.value }), false)} />}
          </Field>
          <Field label="Artist name" hint={!info.artist && known ? <button className="link" onClick={() => set({ artist: known })}>Use “{known}” again</button> : 'The name listeners see. It can be a stage name.'}>
            {(a) => <input {...a} value={info.artist} maxLength={120} onChange={(e) => set({ artist: e.target.value })} onBlur={() => info.artist.trim() && store.set(ARTIST, info.artist.trim())} />}
          </Field>
          <Field label="Version, if there is another one" hint="For example Acoustic or Live. Leave it empty for the original.">
            {(a) => <input {...a} value={info.version} maxLength={60} onChange={(e) => set({ version: e.target.value })} />}
          </Field>
          <Guests guests={info.guests} onChange={(guests) => set({ guests })} />
          <Field label="Genre">
            {(a) => <select {...a} value={info.genre} onChange={(e) => set({ genre: e.target.value })}><option value="">Choose one</option>{GENRES.map((g) => <option key={g}>{g}</option>)}</select>}
          </Field>
          <Field label="Language you sing in">
            {(a) => <select {...a} disabled={info.instrumental} value={info.instrumental ? '' : info.language} onChange={(e) => set({ language: e.target.value })}><option value="">{info.instrumental ? 'No words' : 'Choose one'}</option>{LANGUAGES.map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select>}
          </Field>
        </div>
        <label className="check"><input type="checkbox" checked={info.instrumental} onChange={(e) => set({ instrumental: e.target.checked, ...(e.target.checked && info.explicit === null ? { explicit: false } : {}) })} /> It’s an instrumental, nobody sings</label>
      </section>

      <Explicit lyrics={project.lyrics} value={info.explicit} onChange={(explicit) => set({ explicit })} />
      <Names people={people} onChange={setPeople} rights={rightsLine(info, people, now)} year={info.year ?? Number(now.slice(0, 4))} onYear={(year) => set({ year })} />
      <MadeWithAi release={release} />

      <section>
        <h3>Release date</h3>
        <ReleaseDate release={release} />
      </section>

      <section>
        <h3>Codes</h3>
        <p>Your distributor gives you these for free. Leave them empty now and fill them in later, so you have them at hand.</p>
        <div className="rel-grid">
          <Field label="ISRC, for the recording" hint={info.isrc && !isIsrc(info.isrc) ? 'An ISRC has 12 letters and digits, such as US-ABC-27-00001.' : undefined}>
            {(a) => <input {...a} value={info.isrc} maxLength={20} spellCheck={false} onChange={(e) => set({ isrc: e.target.value })} />}
          </Field>
          <Field label="UPC, for the release" hint={info.upc && !isUpc(info.upc) ? 'A UPC has 12 or 13 digits.' : undefined}>
            {(a) => <input {...a} value={info.upc} maxLength={20} inputMode="numeric" onChange={(e) => set({ upc: e.target.value })} />}
          </Field>
        </div>
      </section>
    </div>
  )
}

function Guests({ guests, onChange }: { guests: string[]; onChange: (g: string[]) => void }) {
  // Typed as one line; split into names only when they leave the field, so a comma can be typed.
  const [text, setText] = useState(guests.join(', '))
  const save = () => onChange(text.split(',').map((g) => g.trim()).filter(Boolean).slice(0, 8))
  return (
    <Field label="Guest artists" hint="Only if somebody else performs on it. Put a comma between names.">
      {(a) => <input {...a} value={text} maxLength={400} onChange={(e) => setText(e.target.value)} onBlur={save} />}
    </Field>
  )
}

function Explicit({ lyrics, value, onChange }: { lyrics: string; value: boolean | null; onChange: (v: boolean) => void }) {
  const says = suggestExplicit(lyrics)
  const words = explicitWords(lyrics)
  return (
    <section>
      <h3>Explicit lyrics</h3>
      <div className="setup-row">
        <YesNo label="Are the lyrics explicit?" value={value} onChange={onChange} />
        <span>
          {says === 'yes' ? 'There is swearing in the lyrics, so “Yes” is probably right.' : says === 'maybe' ? 'Some words may or may not be explicit, depending on the story. You decide.' : says === 'no' ? 'Riff found no words that stores mark as explicit.' : 'There are no lyrics on the Write tab to look through. You decide.'}
        </span>
      </div>
      {words.length > 0 && <ul className="rel-words">{words.map((w) => <li key={w.word}><b>{w.word}</b> in “{w.line}”</li>)}</ul>}
    </section>
  )
}

interface NamesProps { people: People; onChange: (p: People) => void; rights: string; year: number; onYear: (y: number | null) => void }

function Names({ people, onChange, rights, year, onYear }: NamesProps) {
  const [last, setLast] = useState<People | null>(null)
  const { writers, producers, owner } = people
  const blank = !writers.length && !producers.length && !owner
  useEffect(() => { void lastPeople().then(setLast) }, [])
  const writer = (i: number, patch: Partial<People['writers'][number]>) => onChange({ ...people, writers: writers.map((w, k) => (k === i ? { ...w, ...patch } : w)) })

  return (
    <section>
      <h3>Who made it</h3>
      <p>Distributors want first and last names here, not stage names. <strong>These names stay on this computer.</strong> They are not saved in your project file, synced, or sent to any AI. They only go into the details sheet you save for your distributor.</p>
      {blank && last && <div className="setup-row"><button onClick={() => onChange(last)}>Use the same names as last time</button><button className="link" onClick={() => { void forgetLastPeople(); setLast(null) }}>Forget them</button></div>}
      {writers.map((w, i) => (
        <div className="rel-person" key={i}>
          <input value={w.name} maxLength={120} placeholder="First and last name" aria-label={`Songwriter ${i + 1}`} onChange={(e) => writer(i, { name: e.target.value })} />
          <label className="check"><input type="checkbox" checked={w.music} onChange={(e) => writer(i, { music: e.target.checked })} /> wrote music</label>
          <label className="check"><input type="checkbox" checked={w.words} onChange={(e) => writer(i, { words: e.target.checked })} /> wrote words</label>
          <button className="icon" aria-label={`Remove songwriter ${i + 1}`} onClick={() => onChange({ ...people, writers: writers.filter((_, k) => k !== i) })}><CloseIcon /></button>
        </div>
      ))}
      {producers.map((name, i) => (
        <div className="rel-person" key={`p${i}`}>
          <input value={name} maxLength={120} placeholder="First and last name" aria-label={`Producer ${i + 1}`} onChange={(e) => onChange({ ...people, producers: producers.map((p, k) => (k === i ? e.target.value : p)) })} />
          <span>produced it</span>
          <button className="icon" aria-label={`Remove producer ${i + 1}`} onClick={() => onChange({ ...people, producers: producers.filter((_, k) => k !== i) })}><CloseIcon /></button>
        </div>
      ))}
      <div className="setup-row">
        <button onClick={() => onChange({ ...people, writers: [...writers, { name: '', words: !writers.length, music: !writers.length }] })} disabled={writers.length >= 20}>Add a songwriter</button>
        <button onClick={() => onChange({ ...people, producers: [...producers, writers.length === 1 ? writers[0].name : ''] })} disabled={producers.length >= 20}>Add a producer</button>
      </div>
      <div className="rel-grid">
        <Field label="Who owns the song and the recording" hint="Usually you, with your legal name.">
          {(a) => <input {...a} value={owner} maxLength={160} onChange={(e) => onChange({ ...people, owner: e.target.value })} />}
        </Field>
        <Field label="Year" hint={rights ? `© ${rights}, ℗ ${rights}` : 'For the copyright lines.'}>
          {(a) => <input {...a} type="number" min={1900} max={2200} value={year} onChange={(e) => onYear(e.target.value ? Number(e.target.value) : null)} />}
        </Field>
      </div>
    </section>
  )
}

function MadeWithAi({ release: { info, set } }: { release: Release }) {
  const { project } = useStudio()
  const knows = aiUse(project)
  const { ai } = info
  // Where Riff has no record it says nothing: the person has to answer that themselves.
  const unsure = !knows.music && project.ai?.notes === undefined && project.sections.some((s) => Object.values(s.notes).some((n) => n.length))
  const suggested: AiAnswers = { music: unsure ? null : knows.music, vocals: knows.vocals, lyrics: knows.lyrics === 'unknown' ? null : knows.lyrics, tools: knows.tools.join(', ') }
  const answered = ai && [ai.music, ai.vocals, ai.lyrics].some((x) => x !== null)
  const answer = (patch: Partial<AiAnswers>) => set({ ai: { ...(ai ?? { ...suggested, music: null, vocals: null, lyrics: null }), ...patch } })
  const rows: [keyof Omit<AiAnswers, 'tools'>, string][] = [['music', 'Music'], ['vocals', 'Vocals'], ['lyrics', 'Lyrics']]
  return (
    <section id="rel-ai">
      <h3>Made with AI</h3>
      <p>
        Answer truthfully. YouTube says that telling people doesn’t limit your audience or what you can earn, and that keeping quiet about it can get videos removed. Your own singing is never AI, also when Riff tunes it or makes harmonies from it.{' '}
        {knows.text}
      </p>
      {!answered && <div><button onClick={() => set({ ai: suggested })}>Fill in what Riff knows</button></div>}
      <div className="rel-ai">
        {rows.map(([key, name]) => (
          <div key={key}><span>{name}</span><YesNo label={`${name} made with AI?`} value={ai ? ai[key] : null} onChange={(v) => answer({ [key]: v })} /></div>
        ))}
      </div>
      {ai && (ai.music || ai.vocals || ai.lyrics) && (
        <Field label="Which AI tools" hint="Keep this at hand in case your distributor asks where the music comes from." wide>
          {(a) => <input {...a} value={ai.tools} maxLength={400} onChange={(e) => answer({ tools: e.target.value })} />}
        </Field>
      )}
      <p><Out href={SOURCES.youtubeAi}>What YouTube asks</Out>, <Out href={SOURCES.aiCredits}>AI credits on Spotify</Out></p>
    </section>
  )
}

function ReleaseDate({ release: { info, set, now } }: { release: Release }) {
  const { verdict, inStores, suggested } = dateAdvice(info.date, now, info.distributor)
  const name = NAMES[info.distributor]
  const says = {
    none: `Sent to ${name} today, stores should have it by ${longDate(inStores)}. Spotify’s playlist editors want it a week before it comes out.`,
    past: 'That day has already been.',
    soon: `That is too soon. Sent to ${name} today, it can take until ${longDate(inStores)} to reach every store.`,
    tight: `Stores should have it by then, but it is too late to offer it to Spotify’s playlist editors. They want it a week before it comes out.`,
    good: 'That leaves enough time for stores, and to offer it to Spotify’s playlist editors.'
  }[verdict]
  return (
    <>
      <div className="setup-row">
        <input type="date" aria-label="Release date" value={info.date} min={now} onChange={(e) => set({ date: e.target.value })} />
        {verdict !== 'good' && <button onClick={() => set({ date: suggested })}>Use {longDate(suggested)}</button>}
      </div>
      <p>{says} <Out href={info.distributor === 'soundon' ? SOURCES.soundonRelease : SOURCES.routenoteTime}>How long {name} takes now</Out>, <Out href={SOURCES.pitch}>about playlist editors</Out></p>
    </>
  )
}
