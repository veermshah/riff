import '../styles/account.css'
import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react'
import { MAX_PASSWORD, MIN_PASSWORD } from '@shared/account'
import { useAccount } from '../hooks/useAccount'
import {
  account, addToAccount, confirmEmail, deleteAccount, hasAccounts, isTrouble, keepOut, renameComputer, resetPassword, signIn, signOut, syncNow, type Count
} from '../lib/account'
import { bringBack, letGo } from '../lib/collections'
import { exportAll } from '../lib/exportAll'
import { ago } from '../lib/format'
import { everSignedIn, listKept, onKept, type Kept } from '../lib/syncStore'

type Step = 'start' | 'in' | 'up' | 'confirm' | 'forgot' | 'reset'

/** Runs one thing at a time and turns what goes wrong into words. */
function useJob() {
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const run = async (what: string, job: () => Promise<unknown>): Promise<unknown> => {
    if (busy) return null
    setBusy(what)
    setError('')
    try {
      await job()
      return null
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Something went wrong. Try again.')
      return err
    } finally {
      setBusy('')
    }
  }
  return { busy, error, setError, run }
}

/** Sign-in for syncing songs, shown in Settings. */
export function AccountSettings() {
  const { user } = useAccount()
  return (
    <div className="account">
      {hasAccounts && (user ? <SignedIn /> : <SignedOut />)}
      <SetAside />
      <Download />
    </div>
  )
}

function WhatSyncs() {
  return (
    <details className="fold">
      <summary>What is synced, and what isn't</summary>
      <p><strong>Synced:</strong> your songs with their notes and lyrics, your notebook, and release details such as artist name and date.</p>
      <p><strong>Stays on this computer:</strong> recordings and voice memos, covers, the legal names you enter for a release, what you and the AI said to each other, and API keys and sign-ins. On your other computers a song opens without its recordings, and Riff tells you which computer has them.</p>
      <p>No other account can open your songs. They are kept on a server and not encrypted end to end, so whoever runs that server could read them.</p>
    </details>
  )
}

/** What signing in does to what is already here. The same words for a new account and an old one. */
function WhatIsCopied() {
  const [before, setBefore] = useState<boolean | null>(null)
  useEffect(() => void everSignedIn().then(setBefore), [])
  if (before === null) return null
  return (
    <p>
      {before
        ? 'Songs and notes you made while signed in to this account are copied to it. If there are others on this computer, Riff asks you first.'
        : 'The songs and notes on this computer are copied to your account.'}
    </p>
  )
}

/** "2 songs and 1 note" */
const some = ({ songs, notes }: Count) =>
  [songs && `${songs} ${songs === 1 ? 'song' : 'songs'}`, notes && `${notes} ${notes === 1 ? 'note' : 'notes'}`].filter(Boolean).join(' and ')

// ---------------------------------------------------------------------------
// Signed out
// ---------------------------------------------------------------------------

function SignedOut() {
  const { ended } = useAccount()
  const [step, setStep] = useState<Step>(ended ? 'in' : 'start')
  const [email, setEmail] = useState(ended ?? '')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [note, setNote] = useState('')
  const { busy, error, setError, run } = useJob()

  const go = (to: Step) => {
    setStep(to)
    setCode('')
    setNote('')
    setError('')
  }
  const address = email.trim()

  const submit = (label: string, job: () => Promise<unknown>) => (e: FormEvent) => {
    e.preventDefault()
    setNote('')
    void run(label, job)
  }

  const enter = submit('Signing in…', async () => {
    try {
      await signIn(address, password)
    } catch (err) {
      if (!isTrouble(err) || err.trouble !== 'unconfirmed') throw err
      await account.resend(address)
      go('confirm')
    }
  })
  const create = submit('Creating your account…', async () => {
    await account.signUp(address, password)
    go('confirm')
  })
  const confirm = submit('Checking the code…', () => confirmEmail(address, code.replace(/\s/g, ''), password))
  const forgot = submit('Sending a code…', async () => {
    await account.forgot(address)
    setPassword('')
    go('reset')
  })
  const reset = submit('Saving your new password…', () => resetPassword(address, code.replace(/\s/g, ''), password))
  const again = (send: () => Promise<void>) => void run('Sending a code…', async () => {
    await send()
    setCode('')
    setNote('A new code is on its way.')
  })

  const emailField = <Field label="Email" type="email" value={email} onChange={setEmail} autoComplete="username" autoFocus={!email} />
  const codeField = <Field label="Code from the email" value={code} onChange={setCode} autoComplete="one-time-code" inputMode="numeric" pattern="[0-9 ]{4,12}" autoFocus />
  const newPassword = (label: string) => (
    <Field label={label} type="password" value={password} onChange={setPassword} autoComplete="new-password" minLength={MIN_PASSWORD} maxLength={MAX_PASSWORD} hint={`At least ${MIN_PASSWORD} characters.`} />
  )
  const foot = (
    <>
      {error && <p className="error-text" role="alert">{error}</p>}
      {note && !error && <p role="status">{note}</p>}
    </>
  )
  const act = (label: string, back: ReactNode) => (
    <div className="setup-row">
      <button className="primary" type="submit" disabled={!!busy}>{busy || label}</button>
      {back}
    </div>
  )
  const link = (text: string, run: () => void) => <button className="link" type="button" disabled={!!busy} onClick={run}>{text}</button>

  if (step === 'start') {
    return (
      <section>
        <h3>Your songs on all your computers</h3>
        <p>With a free Riff account, what you write here shows up on your other computers. Without one, Riff works the same and everything stays on this computer.</p>
        <WhatSyncs />
        <div className="setup-row">
          <button onClick={() => go('up')}>Create an account</button>
          <button onClick={() => go('in')}>Sign in</button>
        </div>
      </section>
    )
  }
  if (step === 'up') {
    return (
      <section>
        <h3>Create your Riff account</h3>
        <WhatIsCopied />
        <WhatSyncs />
        <form onSubmit={create}>
          {emailField}
          {newPassword('Password')}
          {foot}
          {act('Email me a code', link('I have an account', () => go('in')))}
        </form>
      </section>
    )
  }
  if (step === 'in') {
    return (
      <section>
        <h3>Sign in to your Riff account</h3>
        {ended && <p>You've been signed out. Sign in again to keep syncing. Your songs are still on this computer.</p>}
        <WhatIsCopied />
        <form onSubmit={enter}>
          {emailField}
          <Field label="Password" type="password" value={password} onChange={setPassword} autoComplete="current-password" autoFocus={!!email} />
          {foot}
          {act('Sign in', <>{link('Forgot your password?', () => go('forgot'))}{link('Create an account', () => go('up'))}</>)}
        </form>
      </section>
    )
  }
  if (step === 'confirm') {
    return (
      <section>
        <h3>Check your email</h3>
        <p>We sent a code to <strong className="who">{address}</strong>. It works for 5 minutes. Look in your spam folder too: it comes from Neon Auth, the service that signs you in.</p>
        <form onSubmit={confirm}>
          {codeField}
          {/* Without a password here, as after a restart, there is nothing to sign in with. */}
          {!password && <Field label="Password" type="password" value={password} onChange={setPassword} autoComplete="current-password" />}
          {foot}
          {act('Confirm and sign in', <>{link('Send a new code', () => again(() => account.resend(address)))}{link('Use another email', () => go('up'))}</>)}
        </form>
        <p className="muted">No email at all? You may already have an account. {link('Sign in', () => go('in'))}</p>
      </section>
    )
  }
  if (step === 'forgot') {
    return (
      <section>
        <h3>Choose a new password</h3>
        <p>We'll email you a code to do it with. Your songs stay as they are.</p>
        <form onSubmit={forgot}>
          {emailField}
          {foot}
          {act('Email me a code', link('Back to sign in', () => go('in')))}
        </form>
      </section>
    )
  }
  return (
    <section>
      <h3>Choose a new password</h3>
      <p>If <strong className="who">{address}</strong> has an account, a code is on its way. It works for 5 minutes. A new password signs you out on your other computers.</p>
      <form onSubmit={reset}>
        {codeField}
        {newPassword('New password')}
        {foot}
        {act('Save and sign in', <>{link('Send a new code', () => again(() => account.forgot(address)))}{link('Back to sign in', () => go('in'))}</>)}
      </form>
    </section>
  )
}

interface FieldProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value'> {
  label: string
  value: string
  hint?: string
  onChange: (v: string) => void
}

function Field({ label, hint, value, onChange, type = 'text', ...rest }: FieldProps) {
  const [shown, setShown] = useState(false)
  const id = useId()
  return (
    <div className="account-field">
      <label htmlFor={id}>{label}</label>
      <div className="setup-row">
        <input id={id} {...rest} type={type === 'password' && shown ? 'text' : type} value={value} required spellCheck={false} autoCapitalize="none" aria-describedby={hint ? `${id}-hint` : undefined} onChange={(e) => onChange(e.target.value)} />
        {type === 'password' && <button type="button" className="link" aria-pressed={shown} onClick={() => setShown(!shown)}>{shown ? 'Hide' : 'Show'}<span className="sr-only"> password</span></button>}
      </div>
      {hint && <small id={`${id}-hint`}>{hint}</small>}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Signed in
// ---------------------------------------------------------------------------

function SignedIn() {
  const { user, syncing, synced, problem, stuck, others, unsure, computer } = useAccount()
  const { busy, error, run } = useJob()
  const [name, setName] = useState<string | null>(null)
  const [, tick] = useState(0)
  // "2 min ago" has to keep counting.
  useEffect(() => {
    const id = window.setInterval(() => tick((n) => n + 1), 20_000)
    return () => window.clearInterval(id)
  }, [])

  return (
    <section>
      <h3>Your Riff account</h3>
      <p>Signed in as <strong className="who">{user!.email}</strong></p>
      <div className="setup-row">
        <button disabled={syncing} onClick={() => void syncNow(true)}>Sync now</button>
        <span role="status">
          {syncing ? <><span className="spinner" /> Syncing…</> : problem ? '' : synced ? `Synced ${ago(synced)}` : 'Not synced yet'}
        </span>
      </div>
      {problem && !syncing && <p className={problem.kind === 'offline' ? '' : 'error-text'} role="alert">{problem.text}</p>}
      {stuck.length > 0 && <ul className="account-list">{stuck.map((s) => <li key={s.id}><strong>{s.title}</strong><span>{s.text}</span></li>)}</ul>}
      {unsure.songs + unsure.notes > 0 && (
        <div className="account-ask" role="group" aria-label="Songs and notes made while signed out">
          <p>There {unsure.songs + unsure.notes === 1 ? 'is' : 'are'} <strong>{some(unsure)}</strong> here from when nobody was signed in. Copy {unsure.songs + unsure.notes === 1 ? 'it' : 'them'} to this account? If somebody else made {unsure.songs + unsure.notes === 1 ? 'it' : 'them'}, don't.</p>
          <div className="setup-row">
            <button className="primary" disabled={!!busy || syncing} onClick={() => void run('Copying…', () => addToAccount('unsure'))}>Copy to my account</button>
            <button disabled={!!busy || syncing} onClick={() => void run('Saving…', keepOut)}>Keep on this computer only</button>
          </div>
        </div>
      )}
      {others.songs + others.notes > 0 && (
        <details className="fold">
          <summary>{some(others)} here {others.songs + others.notes === 1 ? "isn't" : "aren't"} in this account</summary>
          <p>{others.songs + others.notes === 1 ? 'It belongs' : 'They belong'} to another account that was used on this computer, or you chose to keep {others.songs + others.notes === 1 ? 'it' : 'them'} out.</p>
          <div className="setup-row"><button disabled={!!busy || syncing} onClick={() => void run('Copying…', () => addToAccount('others'))}>Copy {others.songs + others.notes === 1 ? 'it' : 'them'} to my account</button></div>
        </details>
      )}
      <Field
        label="Name of this computer"
        value={name ?? computer}
        maxLength={40}
        hint="Shown on your other computers, next to recordings that are here."
        onChange={setName}
        onBlur={() => { if (name !== null) void renameComputer(name).then(() => setName(null)) }}
      />
      <WhatSyncs />
      <div className="setup-row">
        <button disabled={!!busy} onClick={() => void run('Signing out…', signOut)}>{busy === 'Signing out…' ? busy : 'Sign out'}</button>
        <span className="muted">Your songs stay on this computer.</span>
      </div>
      {error && <p className="error-text" role="alert">{error}</p>}
      <DeleteAccount email={user!.email} />
    </section>
  )
}

const WORD = 'delete'

function DeleteAccount({ email }: { email: string }) {
  const [typed, setTyped] = useState('')
  const [password, setPassword] = useState('')
  const { busy, error, run } = useJob()
  return (
    <details className="fold">
      <summary>Delete everything in your account</summary>
      <p>This deletes every song, note and release detail stored in the account of {email}, right away and for good, and signs you out on all your computers.</p>
      <p>The songs, notes and recordings on this computer stay here. Your other computers keep the copies they have.</p>
      <p>Your email address and password stay with the sign-in service, which doesn't let Riff remove them. Ask whoever runs this copy of Riff to do that.</p>
      <form onSubmit={(e) => { e.preventDefault(); void run('Deleting…', () => deleteAccount(password)) }}>
        <Field label="Your password" type="password" value={password} onChange={setPassword} autoComplete="current-password" />
        <Field label={`Type "${WORD}" to confirm`} value={typed} onChange={setTyped} autoComplete="off" />
        {error && <p className="error-text" role="alert">{error}</p>}
        <div className="setup-row"><button className="danger" type="submit" disabled={!!busy || typed.trim().toLowerCase() !== WORD || !password}>{busy || 'Delete everything'}</button></div>
      </form>
    </details>
  )
}

// ---------------------------------------------------------------------------
// On this computer
// ---------------------------------------------------------------------------

/** What another computer deleted while its recordings are here. */
function SetAside() {
  const [kept, setKept] = useState<Kept[]>([])
  const [sure, setSure] = useState<string | null>(null)
  const { error, run } = useJob()
  useEffect(() => {
    const refresh = () => void listKept().then((k) => setKept(k ?? []))
    refresh()
    return onKept(refresh)
  }, [])
  if (!kept.length) return null

  const restore = (k: Kept) => run('Bringing it back…', async () => {
    if (!(await bringBack(k))) throw new Error("That couldn't be stored on this computer. Free up some space and try again.")
  })
  const drop = async (k: Kept) => {
    await letGo(k)
    setSure(null)
  }
  return (
    <section>
      <h3>Set aside for you</h3>
      <p>These were deleted on another computer, but recordings, a cover or names that belong to them are only here. Riff keeps them until you decide.</p>
      <ul className="account-list">
        {kept.map((k) => (
          <li key={k.key}>
            <span className="grow">
              <strong>{k.title}</strong>
              <span>{k.note ? 'Voice memo' : k.deleted ? 'The whole song' : 'As it was, with the recordings that were removed'}, {k.by ? `from ${k.by}, ` : ''}{ago(k.at)}</span>
            </span>
            {sure === k.key ? (
              <>
                <button className="danger" onClick={() => void drop(k)}>Delete for good</button>
                <button onClick={() => setSure(null)}>Keep</button>
              </>
            ) : (
              <>
                <button onClick={() => void restore(k)}>Bring back</button>
                <button onClick={() => setSure(k.key)}>Delete</button>
              </>
            )}
          </li>
        ))}
      </ul>
      {error && <p className="error-text" role="alert">{error}</p>}
    </section>
  )
}

function Download() {
  const { busy, error, run } = useJob()
  const [done, setDone] = useState('')
  return (
    <section>
      <h3>Download everything</h3>
      <p>One zip file with every song on this computer as a project file, recordings included, and your notebook as text. It also has your covers and <strong>the legal names you entered</strong>, so think before you pass it on.</p>
      <div className="setup-row">
        <button disabled={!!busy} onClick={() => { setDone(''); void run('Packing…', async () => setDone((await exportAll()) ?? '')) }}>{busy || 'Download everything'}</button>
        {done && <span role="status" className="who">{done}</span>}
      </div>
      {error && <p className="error-text" role="alert">{error}</p>}
    </section>
  )
}
