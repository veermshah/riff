import { DISTRIBUTOR, kitSteps, toolLinks, type Distributor } from '@shared/kit'
import { SOURCES, type Place } from '@shared/readiness'
import { DISTRIBUTORS, LEAD, addDays, addWorkingDays, aiAnswered, aiText, httpsUrl, isSpotifyArtist, type LinkId, type ReleaseStatus } from '@shared/release'
import { useStudio } from '../../hooks/studio'
import type { Release } from '../../hooks/useRelease'
import { api, store } from '../../lib/api'
import { makeKit } from '../../lib/kit'
import { Choice, Copy, Field, longDate, Out } from './bits'

const ARTIST_PAGE = 'riff.spotifyArtist'
const STATUSES: [ReleaseStatus, string][] = [['draft', 'Not sent'], ['sent', 'Sent'], ['review', 'In review'], ['returned', 'Sent back'], ['live', 'Out now']]
const LINK_NAMES: [LinkId, string][] = [['spotify', 'Spotify'], ['apple', 'Apple Music'], ['youtubeMusic', 'YouTube Music'], ['soundcloud', 'SoundCloud']]

/** From a finished song to Spotify, through a distributor that costs nothing. */
export function Stores({ release, go, check }: { release: Release; go: (to: Place) => void; check: () => void }) {
  const { project, latest, work, working } = useStudio()
  const { info, set, people, cover, master, items, now } = release
  const d = DISTRIBUTOR[info.distributor]
  const steps = kitSteps(project, people, now)
  const fixes = items.filter((i) => i.state === 'fix').length
  const unheard = items.some((i) => i.state === 'wait')
  const done = steps.filter((s) => info.done.includes(s.id)).length

  const save = () => work(`Packing the ${d.name} kit…`, async (ctl) => {
    const { onProgress = () => {}, signal } = ctl
    const song = latest.current
    const made = await master({ signal, onProgress: (p) => onProgress(p * 0.75) })
    const zip = await makeKit(song, people, cover!.file, made, now, { signal, onProgress: (p) => onProgress(0.75 + p * 0.25) })
    const path = await api.saveFile(zip, `${song.title} for ${d.name}`, { label: 'Release kit', ext: ['zip'] })
    return path && `Saved ${path}. Unpack it, then fill in the form.`
  }, true)

  return (
    <div className="rel-details">
      <section>
        <h3>Who sends it to Spotify</h3>
        <p>Spotify only takes songs from distributors. These two are free: they keep a part of what your song earns, and send it to Apple Music, YouTube Music and other stores too.</p>
        <div className="rel-who" role="group" aria-label="Distributor">
          {DISTRIBUTORS.map((id) => <Who key={id} d={DISTRIBUTOR[id]} now={now} on={info.distributor === id} pick={() => id !== info.distributor && set({ distributor: id, done: [] })} />)}
        </div>
      </section>

      <section>
        <h3>Your kit</h3>
        <p>One zip with the finished song ({d.audio.label}), your cover, and a sheet with everything {d.name} asks for. <strong>The sheet has legal names in it</strong>, so only share it with your distributor. Riff sends nothing itself.</p>
        <div className="setup-row">
          {!cover ? <button className="primary" onClick={() => go('cover')}>Make a cover first</button> : (
            <>
              <button className={fixes ? '' : 'primary'} disabled={!!working || !project.slots.length} onClick={() => void save()}>{fixes ? 'Save the kit anyway' : `Save the ${d.name} kit`}</button>
              {fixes > 0 ? <button className="primary" onClick={check}>See what to fix first</button> : unheard && <button onClick={check}>Check it first</button>}
            </>
          )}
          <span>{fixes > 0 ? `There ${fixes === 1 ? 'is still 1 thing' : `are still ${fixes} things`} to fix. ${d.name} would send the song back.` : unheard ? 'The details are in order. Riff hasn’t listened to the finished song yet.' : 'Everything Riff can check is in order.'}</span>
        </div>
      </section>

      <section>
        <h3>Fill in the form</h3>
        <div className="setup-row">
          <Out href={d.login}>Open {d.name}</Out>
          <span>Keep Riff next to it and copy the answers across. {done > 0 && `${done} of ${steps.length} done.`}</span>
        </div>
        <ol className="rel-form">
          {steps.map((s) => {
            const ticked = info.done.includes(s.id)
            return (
              <li key={s.id} className={ticked ? 'done' : ''}>
                <label className="check"><input type="checkbox" checked={ticked} onChange={() => set({ done: ticked ? info.done.filter((x) => x !== s.id) : [...info.done, s.id], ...(s.id === 'send' && !ticked && info.status === 'draft' ? { status: 'sent' as const } : {}) })} /> <strong>{s.title}</strong></label>
                {s.text && <p>{s.text}</p>}
                {s.fields.length > 0 && (
                  <dl>
                    {s.fields.map((f) => (
                      <div key={f.label}>
                        <dt>{f.label}</dt>
                        <dd>{f.value || (f.note ? '' : <em>Not filled in yet</em>)}{f.note && <small>{f.note}</small>}</dd>
                        {f.value ? <Copy text={f.value} label={f.label} /> : !f.note && <button className="rel-copy" onClick={() => go(f.label === 'File' ? 'cover' : 'details')} aria-label={`Fill in ${f.label}`}>Fill in</button>}
                      </div>
                    ))}
                  </dl>
                )}
              </li>
            )
          })}
        </ol>
        <AskedAboutAi release={release} d={d} go={go} />
        <p>These answers follow {d.name}’s own pages, as they were in December 2026: {d.sources.map(([name, url], i) => <span key={url}>{i > 0 && ', '}<Out href={url}>{name}</Out></span>)}.</p>
      </section>

      <Progress release={release} d={d} />
    </div>
  )
}

function Who({ d, now, on, pick }: { d: Distributor; now: string; on: boolean; pick: () => void }) {
  const lead = LEAD[d.id]
  return (
    <button aria-pressed={on} className={on ? 'on' : ''} onClick={pick}>
      <b>{d.name} {d.plan}</b>
      <span>You keep {d.keeps} of the streaming income.</span>
      <span>{d.about}</span>
      <span>Sent today, it should be in stores by {longDate(addDays(addWorkingDays(now, lead.review), lead.stores))}.</span>
    </button>
  )
}

function AskedAboutAi({ release: { info }, d, go }: { release: Release; d: Distributor; go: (to: Place) => void }) {
  if (!aiAnswered(info.ai)) return <div className="setup-row rel-box"><span>Answer the AI questions in the details, so Riff can write down what to say if {d.name} asks.</span><button onClick={() => go('ai')}>Answer them</button></div>
  const said = aiText(info.ai)
  const links = toolLinks(info.ai.tools)
  const uses = info.ai.music || info.ai.vocals || info.ai.lyrics
  return (
    <div className="rel-box rel-asked">
      <strong>If they ask about AI, answer truthfully</strong>
      <p>Does the form have its own questions about AI? Fill them in there. If the team writes to you, this is what you can say.{uses && d.id === 'routenote' && ' RouteNote doesn’t want AI companies named as artist or in the credits, but it can ask you which tools you used.'}</p>
      <div className="rel-say"><p>{said}</p><Copy text={[said, ...links].join('\n')} label="the answer about AI" /></div>
      {links.length > 0 && <p>{links.map((l, i) => <span key={l}>{i > 0 && ', '}<Out href={l}>{l.replace('https://', '')}</Out></span>)}</p>}
      {uses && <p>Spotify can show AI credits next to a song. They are optional, and they come through your distributor. <Out href={SOURCES.aiCredits}>About AI credits</Out></p>}
    </div>
  )
}

function Progress({ release: { info, set, now }, d }: { release: Release; d: Distributor }) {
  const { status, date } = info
  const saved = store.get(ARTIST_PAGE)
  const pitch = date && now <= date && status !== 'live' && status !== 'draft'
  return (
    <section id="rel-progress">
      <h3>Where is it now?</h3>
      <Choice label="Where is your release?" value={status} options={STATUSES} onChange={(s) => set({ status: s })} />
      <p>
        {status === 'draft' ? 'Riff can’t look inside your distributor’s account, so change this yourself when something happens.'
          : status === 'sent' || status === 'review' ? `${d.name} writes to you when it has looked at your song. Watch your email, also the spam folder.`
            : status === 'returned' ? `Read in the email from ${d.name} what has to change. Fix it here, save a new kit, and send it again. That happens to many first releases.`
              : 'It’s out. Now make sure the profiles are yours.'}
      </p>
      {pitch && <p><strong>Offer it to Spotify’s playlist editors</strong> as soon as it shows up as upcoming in Spotify for Artists, and at least a week before {longDate(date)}. It is free, and it also puts the song in your followers’ Release Radar. <Out href={SOURCES.pitch}>How that works</Out></p>}
      {status === 'live' && (
        <>
          <ol className="rel-how">
            <li><Out href="https://artists.spotify.com/claim">Claim your page in Spotify for Artists</Out>. Then you can add a photo and see who listens. Use a real photo of yourself, not an AI picture. <Out href={SOURCES.aiPersona}>Why that matters</Out></li>
            <li>Ask {d.name} for an <Out href="https://support.google.com/youtube/answer/7336634">Official Artist Channel</Out> on YouTube. It joins your own channel with the one YouTube makes for your releases. Have at least one public video first.</li>
            <li>Copy the ISRC and UPC from {d.name} into the details here, so you have them for your next release or another distributor.</li>
            <li>Spotify pays for a song once it had 1,000 streams in the last 12 months, from enough different people. <Out href={SOURCES.earning}>The rules</Out></li>
          </ol>
          <div className="rel-grid">{LINK_NAMES.map(([id, name]) => <LinkField key={id} label={`Your song on ${name}`} value={info.links[id] ?? ''} onChange={(v) => set({ links: { ...info.links, [id]: v || undefined } })} />)}</div>
        </>
      )}
      <div className="rel-grid">
        <LinkField
          label="Your artist page on Spotify" value={info.spotifyArtist} check={(v) => isSpotifyArtist(v)} wrong="It looks like open.spotify.com/artist/…"
          hint={!info.spotifyArtist && saved ? <button className="link" onClick={() => set({ spotifyArtist: saved })}>Use the page you saved before</button> : 'In Spotify, open your page, press the three dots, then Share and “Copy link to artist”.'}
          onChange={(v) => { set({ spotifyArtist: v }); if (v) store.set(ARTIST_PAGE, v) }}
        />
      </div>
    </section>
  )
}

interface LinkProps { label: string; value: string; onChange: (v: string) => void; hint?: React.ReactNode; check?: (v: string) => boolean; wrong?: string }

function LinkField({ label, value, onChange, hint, check = () => true, wrong = 'Paste the whole address, starting with https://' }: LinkProps) {
  const type = (raw: string, input: HTMLInputElement) => {
    const text = raw.trim()
    const url = httpsUrl(text)
    const good = !text || (!!url && check(url))
    input.setCustomValidity(good ? '' : wrong)
    if (good) onChange(url)
  }
  return (
    <Field label={label} hint={value ? <Out href={value}>Open it</Out> : hint}>
      {(a) => <input {...a} key={value} type="url" defaultValue={value} maxLength={500} placeholder="https://" onBlur={(e) => { type(e.target.value, e.target); e.target.reportValidity() }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} />}
    </Field>
  )
}
