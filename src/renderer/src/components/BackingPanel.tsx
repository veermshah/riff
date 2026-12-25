import { useCallback, useEffect, useId, useState, type FormEvent } from 'react'
import type { AiTask } from '@shared/backing'
import { bandLane, ENDING, hearBefore, hearVersion, missingEnd, nameOf, versionsOf, type VersionGroup } from '@shared/backingLanes'
import { ADDABLE, type Addable, type BackingStatus } from '@shared/backingCalls'
import { MAX_SOUND, stepSeconds, type Lane, type Project } from '@shared/project'
import { namesSomeone } from '@shared/names'
import type { BackingWork } from '../hooks/useBacking'
import { useStudio } from '../hooks/studio'
import { api, store } from '../lib/api'
import { clock } from '../lib/format'
import { BackingSetup } from './BackingSetup'
import '../styles/backing.css'

type Where = 'computer' | 'huggingface'
type What = Extract<AiTask, 'follow' | 'new' | 'vocal'>

const WHAT: [What, string, string][] = [
  ['follow', 'Follow my song', 'Plays your chords, rhythm and sections in the style you describe. Your Vocal melody is left out, so there is room for you to sing it.'],
  ['new', 'Something new', 'Makes up its own chords and parts in your tempo and key. What you wrote in Arrange is not used.'],
  ['vocal', 'Around my singing', 'Listens to the vocal you recorded and plays along with it. If you hear your voice twice afterwards, it ended up in the music as well: mute your vocal track or try another version.']
]

/** Ask the desktop app how ACE-Step is doing, again and again while somebody is looking. */
function useStatus(watching: boolean) {
  const [status, setStatus] = useState<BackingStatus | null>(null)
  const check = useCallback(async () => {
    const now = await api.desktop?.call('backing:status').catch(() => null)
    if (now) setStatus(now)
  }, [])
  useEffect(() => {
    if (!watching) return
    void check()
    const timer = window.setInterval(() => void check(), 4000)
    return () => window.clearInterval(timer)
  }, [check, watching])
  return { status, check }
}

/** Backing music made by an AI, in the song's tempo and key, to sing over. */
export function BackingPanel({ onImport }: { onImport: () => void }) {
  const { project, edit, backing } = useStudio()
  const [open, setOpen] = useState(false)
  const lane = bandLane(project)
  const { work, trouble } = backing
  const id = useId()
  return (
    <section className="backing" aria-label="Backing music">
      <div className="backing-bar">
        <button className={`backing-open${open ? ' on' : ''}`} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
          {open ? 'Close' : lane ? 'Make more backing music' : 'Make backing music with AI'}
        </button>
        {work ? <Working work={work} elsewhere={work.song !== project.id} onCancel={backing.cancel} />
          : !lane && !project.bandMuted && <span className="backing-hint">A full band in any style, in time with your song, to sing over.</span>}
        <span className="spacer" />
        {(lane || project.bandMuted) && (
          <label className="check" title="The instruments you wrote in Arrange">
            <input type="checkbox" checked={!project.bandMuted} onChange={(e) => edit((p) => ({ ...p, bandMuted: !e.target.checked }))} />
            Play Riff’s own instruments
          </label>
        )}
      </div>
      {trouble && <p className="backing-trouble" role="alert">{trouble.message} <button className="link" onClick={backing.clearTrouble}>OK</button></p>}
      {lane && <Versions lane={lane} />}
      {open && <div id={id} className="backing-body">{api.desktop ? <Maker lane={lane} onImport={onImport} /> : <OnTheWeb onImport={onImport} />}</div>}
    </section>
  )
}

function OnTheWeb({ onImport }: { onImport: () => void }) {
  return (
    <>
      <p>AI backing music needs the Riff desktop app, because the music model runs on your own computer and a web page can’t reach it. In the app it can play your song in any style you describe.</p>
      <p>Here you can sing over Riff’s own instruments, or bring a track you already have.</p>
      <div className="setup-row"><button onClick={onImport}>Import a backing track</button></div>
    </>
  )
}

const STAGES: Record<BackingWork['stage'], string> = {
  listening: 'Getting your song ready',
  sending: 'Sending it to the music model',
  waiting: 'Waiting for its turn',
  loading: 'Loading the music model. The first time it is downloaded too, which can take an hour',
  making: 'Playing',
  fetching: 'Bringing it back',
  fitting: 'Lining it up with your song',
  holding: 'Ready. It goes into your song when you stop recording'
}

function Working({ work, elsewhere, onCancel }: { work: BackingWork; elsewhere: boolean; onCancel: () => void }) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const amount = work.stage === 'making' && work.amount !== null ? Math.round(work.amount * 100) : null
  return (
    <span className="vocal-status backing-work" role="status">
      <span className="spinner" />
      <span>
        {STAGES[work.stage]}{elsewhere ? ` for “${work.title}”` : ''}{work.of > 1 ? `, version ${work.version} of ${work.of}` : ''}{amount !== null ? `, ${amount}%` : ''}
        <span className="backing-time"> {clock((now - work.since) / 1000)}</span>
      </span>
      <button onClick={onCancel}>Stop</button>
    </span>
  )
}

/** The versions made so far, to switch between while the song plays. */
function Versions({ lane }: { lane: Lane }) {
  const { project, edit, player } = useStudio()
  const groups = versionsOf(project, lane)
  const stepSec = stepSeconds(project.bpm)
  const listen = (change: () => void, group: VersionGroup) => {
    change()
    // A part that was made again is heard from a moment before it starts.
    if (!group.whole) player.jump(Math.max(0, group.range[0] - Math.round(2 / stepSec)))
    if (!player.playing) setTimeout(() => void player.play(), 50)
  }
  const on = groups.flatMap((g) => g.versions).filter((v) => v.heard).map((v) => v.take.source)
  const old = on.some((s) => s?.bpm !== undefined && Math.abs(s.bpm - project.bpm) > 0.01)
  const drifts = on.some((s) => s?.timing === 'drifts')
  const unsure = on.some((s) => s?.timing === 'unsure')
  return (
    <div className="backing-versions">
      {groups.map((g) => (g.whole && groups.length === 1 && g.versions.length === 1 ? null : (
        <div key={`${g.label}${g.range[0]}`} className="backing-group">
          <span>{g.label}</span>
          <div className="seg small" role="group" aria-label={`Versions of ${g.label}`}>
            {!g.whole && g.label !== ENDING && <button className={g.versions.some((v) => v.heard) ? '' : 'on'} onClick={() => listen(() => edit((p) => hearBefore(p, lane.id, g)), g)}>Before</button>}
            {g.versions.map((v) => (
              <button key={v.take.id} className={v.heard ? 'on' : ''} aria-pressed={v.heard} title={`${v.take.name}: ${v.take.source?.prompt ?? ''}`} onClick={() => listen(() => edit((p) => hearVersion(p, lane.id, v.take.id)), g)}>
                {v.name}
              </button>
            ))}
          </div>
        </div>
      )))}
      {old ? <p className="backing-trouble">Your song’s tempo changed after this was made, so it no longer fits. Make new versions, or set the tempo back to {on.find((s) => s?.bpm)?.bpm}.</p>
        : drifts ? <p className="backing-trouble">This version doesn’t keep your song’s tempo, so it slides away from the beat. Try another version, or follow your song more closely.</p>
        : unsure ? <p className="backing-note">Riff couldn’t find a clear beat in this version, so check by ear that it sits with your song.</p> : null}
    </div>
  )
}

function Maker({ lane, onImport }: { lane: Lane | undefined; onImport: () => void }) {
  const { project, edit, player, backing, settings, withAi } = useStudio()
  const { status, check } = useStatus(true)
  const [where, setWhere] = useState<Where>(() => (store.get('riff.backing.where') === 'huggingface' ? 'huggingface' : 'computer'))
  const [what, setWhat] = useState<What>('follow')
  const [style, setStyle] = useState(() => lane?.takes.filter((t) => t.source?.prompt).at(-1)?.source?.prompt ?? project.sound ?? '')
  const [describing, setDescribing] = useState(false)
  const [problem, setProblem] = useState('')
  const [follow, setFollow] = useState(0.7)
  const [versions, setVersions] = useState(2)
  const [instruments, setInstruments] = useState<Addable[]>(['drums', 'bass', 'guitar', 'keyboard'])
  const busy = !!backing.work || describing
  const demo = where === 'huggingface'
  const ready = demo || !!status?.running
  const task: What = demo ? 'new' : what

  const move = (w: Where) => {
    store.set('riff.backing.where', w)
    setWhere(w)
  }
  /** The band knows sounds, not names, so "like …" is turned into a description first. */
  const describe = async (): Promise<string | null> => {
    setDescribing(true)
    setProblem('')
    const res = await api.ai('describeSound', { prompt: style.trim(), song: songLine(project), study: project.study }).catch((err) => ({ ok: false as const, error: err instanceof Error ? err.message : String(err) }))
    setDescribing(false)
    if (!res.ok) {
      setProblem(res.error)
      return null
    }
    setStyle(res.sound)
    if (res.study && res.study !== project.study) edit((p) => ({ ...p, study: res.study }))
    return res.sound
  }
  const make = async (e: FormEvent) => {
    e.preventDefault()
    const prompt = settings.ai && namesSomeone(style) ? await describe() : style.trim()
    if (prompt) void backing.make({ task, where, prompt, versions: demo ? 1 : versions, follow, ...(task === 'vocal' ? { instruments } : {}) })
  }

  const range = player.region ?? [player.slot.from, player.slot.to] as [number, number]
  const seconds = (range[1] - range[0]) * stepSeconds(project.bpm)
  const gap = lane ? missingEnd(project, lane) : 0
  const heardThere = !!lane?.clips.some((c) => c.start < range[1] && c.start + c.length / stepSeconds(project.bpm) > range[0])
  // Making all of it again is what the big button does.
  const partial = range[1] - range[0] < player.total
  const again = (t: 'redo' | 'extend') => void backing.make({ task: t, where: 'computer', prompt: style.trim(), versions: t === 'redo' ? versions : 1, range })
  const needsBigger = task === 'vocal' && status?.bigger === 'missing'

  return (
    <>
      <div className="setup-row">
        <span>Made on</span>
        <div className="seg" role="group" aria-label="Where the music is made">
          <button className={demo ? '' : 'on'} aria-pressed={!demo} onClick={() => move('computer')}>This computer</button>
          <button className={demo ? 'on' : ''} aria-pressed={demo} onClick={() => move('huggingface')}>A free online demo</button>
        </div>
      </div>

      {demo ? <Demo status={status} onCheck={check} />
        : !status ? <p className="vocal-status"><span className="spinner" /> Looking for ACE-Step…</p>
        : !status.running && <BackingSetup key={status.address} status={status} onCheck={check} />}

      {ready && (
        <form className="backing-form" onSubmit={(e) => void make(e)}>
          {!demo && (
            <>
              <div className="setup-row">
                <span>What to play</span>
                <div className="seg" role="group" aria-label="What to play">
                  {WHAT.map(([t, name]) => <button type="button" key={t} className={what === t ? 'on' : ''} aria-pressed={what === t} onClick={() => setWhat(t)}>{name}</button>)}
                </div>
              </div>
              <p className="backing-note">{WHAT.find(([t]) => t === what)![2]}</p>
            </>
          )}
          {needsBigger ? <Bigger onCheck={check} /> : (
            <>
              <label className="backing-style">
                Style
                <textarea rows={3} value={style} onChange={(e) => setStyle(e.target.value)} maxLength={MAX_SOUND} placeholder="Warm soul, live drums, upright bass, Rhodes piano, slow and intimate" />
              </label>
              <div className="setup-row">
                <button type="button" disabled={busy || !style.trim()} onClick={() => withAi(() => void describe())}>Describe it for the band</button>
                <span className="backing-note" role="status">
                  {describing ? <><span className="spinner" /> Looking up what makes that sound…</>
                    : namesSomeone(style) ? 'The band knows sounds, not names. Riff turns this into a description of the feel first.'
                    : 'Type “like” and an artist or a song, and Riff describes that feel for the band. You can change the words after.'}
                </span>
              </div>
              {problem && <p className="backing-trouble" role="alert">{problem}</p>}
              {task === 'follow' && (
                <label className="backing-follow">
                  How closely to follow your song
                  <span><small>Loosely</small><input type="range" min={0.2} max={1} step={0.05} value={follow} onChange={(e) => setFollow(+e.target.value)} /><small>Closely</small></span>
                </label>
              )}
              {task === 'vocal' && (
                <fieldset className="backing-band">
                  <legend>Instruments</legend>
                  {ADDABLE.map((x) => (
                    <label key={x} className="check">
                      <input type="checkbox" checked={instruments.includes(x)} onChange={(e) => setInstruments((list) => (e.target.checked ? [...list, x] : list.filter((y) => y !== x)))} />
                      {x[0].toUpperCase() + x.slice(1)}
                    </label>
                  ))}
                </fieldset>
              )}
              <div className="setup-row">
                {!demo && (
                  <>
                    <span>Versions to choose from</span>
                    <div className="seg" role="group" aria-label="Versions to choose from">
                      {[1, 2, 4].map((n) => <button type="button" key={n} className={versions === n ? 'on' : ''} aria-pressed={versions === n} onClick={() => setVersions(n)}>{n}</button>)}
                    </div>
                  </>
                )}
                <button type="submit" className="primary" disabled={busy || !style.trim() || (task === 'vocal' && !instruments.length)}>
                  {demo || versions === 1 ? 'Make backing music' : `Make ${versions} versions`}
                </button>
              </div>
              {!style.trim() && <p className="backing-note">Describe the sound first: a genre, a few instruments, a mood.</p>}
            </>
          )}
          {!demo && lane && !needsBigger && (partial || gap > 1) && (
            <div className="setup-row backing-again">
              {partial && <button type="button" disabled={busy || !style.trim() || seconds < 3 || !heardThere} onClick={() => again('redo')}>Make {theName(nameOf(project, range))} again</button>}
              {gap > 1 && <button type="button" disabled={busy || !style.trim()} onClick={() => again('extend')}>Fill the last {clock(gap)}</button>}
              {partial && <span className="backing-note">
                {seconds < 3 ? 'Pick at least 3 seconds.' : !heardThere ? 'There is no backing music in this part yet.' : seconds > 88 ? 'Only the first minute and a half is made at a time.' : 'The rest stays as it is. Click another section above the tracks, or drag over the bars, to change a different part.'}
              </span>}
            </div>
          )}
        </form>
      )}

      <p className="backing-note">
        Music made here is AI music. Riff keeps a note of it for when you release the song. Before you do, listen for anything that sounds like a song you know.{' '}
        Have a track already? <button type="button" className="link" onClick={onImport}>Import it</button>
        {status?.ours && status.running && <> <button type="button" className="link" disabled={busy} onClick={() => void api.desktop!.call('backing:stop').then(check)}>Stop ACE-Step</button></>}
      </p>
    </>
  )
}

/** What the band's description has to fit. */
const songLine = (p: Project) => `${p.bpm} bpm, ${p.key}. ${p.parts.length ? `Instruments: ${p.parts.map((x) => x.name).join(', ')}.` : ''}${p.sound ? ` So far: ${p.sound}.` : ''}`

const theName = (name: string) => (/^Bars? /.test(name) ? name.toLowerCase() : `the ${name}`)

function Bigger({ onCheck }: { onCheck: () => Promise<void> }) {
  const [state, setState] = useState<{ busy: boolean; message: string }>({ busy: false, message: '' })
  const get = async () => {
    setState({ busy: true, message: '' })
    const { message } = await api.desktop!.call('backing:bigger')
    await onCheck()
    setState({ busy: false, message })
  }
  return (
    <>
      <p>Playing along with a voice takes ACE-Step’s bigger model. It is one more free download of about 5 GB, and it works about six times slower than the quick one.</p>
      <div className="setup-row">
        {state.busy
          ? <span className="vocal-status" role="status"><span className="spinner" /> Getting the bigger model. This can take an hour. You can keep working. <button type="button" onClick={() => void api.desktop!.call('backing:cancel')}>Stop waiting</button></span>
          : <button type="button" className="primary" onClick={() => void get()}>Get the bigger model</button>}
      </div>
      {state.message && <p className="backing-trouble" role="alert">{state.message}</p>}
    </>
  )
}

/** The same kind of model on Hugging Face, for computers that can't run it. */
function Demo({ status, onCheck }: { status: BackingStatus | null; onCheck: () => Promise<void> }) {
  const [key, setKey] = useState('')
  const [said, setSaid] = useState('')
  const save = async (value: string | null) => {
    setSaid('Checking…')
    const { ok, message } = await api.desktop!.call('backing:signIn', value)
    setSaid(message)
    if (ok) setKey('')
    await onCheck()
  }
  return (
    <div className="backing-setup">
      <p>
        For computers that can’t run the model. A volunteer’s demo on <a href="https://huggingface.co/spaces/victor/ace-step-jam" target="_blank" rel="noreferrer">Hugging Face</a> makes the music.
        Your description, tempo, key and song length are sent there, and nothing you recorded or wrote. It can’t hear your song, so it always makes something new, up to 4 minutes long.
        The free time is short: often one song a day, and a few more with a free account. The demo can also be busy or gone.
      </p>
      {status?.signedIn ? <p>Your Hugging Face key is saved on this computer. <button className="link" onClick={() => void save(null)}>Forget it</button></p> : (
        <details className="fold">
          <summary>Use your own free account</summary>
          <ol>
            <li>Sign up at <a href="https://huggingface.co/join" target="_blank" rel="noreferrer">huggingface.co</a>. It is free.</li>
            <li><a href="https://huggingface.co/settings/tokens/new?tokenType=fineGrained" target="_blank" rel="noreferrer">Make a fine-grained key</a>. Give it a name and leave every box unticked, so it can’t open anything of yours.</li>
            <li>Paste it here. It is sent along with each request, only to show whose free time it uses.</li>
          </ol>
          <form className="setup-row" onSubmit={(e) => { e.preventDefault(); void save(key) }}>
            <input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder="hf_…" aria-label="Hugging Face key" autoComplete="off" />
            <button type="submit" disabled={!key.trim()}>Save key</button>
          </form>
        </details>
      )}
      {said && <p role="status">{said}</p>}
    </div>
  )
}
