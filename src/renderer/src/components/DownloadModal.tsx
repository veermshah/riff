import { useEffect, useRef, useState, type ReactNode } from 'react'
import { DOWNLOADS, downloadUrl, RELEASES_URL, REPO_URL, type Download, type System } from '@shared/downloads'
import type { Newest } from '../lib/releases'
import { CloseIcon } from './Icons'

/** Straight to the file when the release is known to have it, otherwise to GitHub's page, so no link can be a dead end. */
export function DownloadLink({ file, newest, onGo, className, children }: { file: Download; newest: Newest; onGo?: () => void; className?: string; children: ReactNode }) {
  const there = typeof newest === 'object' && file.file in newest.files
  return there
    ? <a className={className} href={downloadUrl(file.file)} onClick={onGo}>{children}</a>
    : <a className={className} href={RELEASES_URL} target="_blank" rel="noreferrer" onClick={onGo}>{children}</a>
}

const megabytes = (bytes: number) => `${Math.round(bytes / 1e6)} MB`

const FIRST: Record<System, { name: string; steps: ReactNode[] }> = {
  mac: {
    name: 'Mac',
    steps: [
      <>Open the file you downloaded and drag Riff into Applications.</>,
      <>Open Riff. macOS says it couldn't check it. Click <strong>Done</strong>, not Move to Trash.</>,
      <>Open <strong>System Settings</strong>, then <strong>Privacy &amp; Security</strong>. Near the bottom, next to Riff, click <strong>Open Anyway</strong> and confirm.</>,
      <>Allow the microphone the first time you record.</>
    ]
  },
  windows: {
    name: 'Windows',
    steps: [
      <>If your browser says the file isn't often downloaded, choose <strong>Keep</strong>.</>,
      <>Open the file. In the blue "Windows protected your PC" box, click <strong>More info</strong>, then <strong>Run anyway</strong>.</>,
      <>Riff installs for you alone, so no administrator is needed, and then opens.</>
    ]
  },
  linux: {
    name: 'Linux',
    steps: [
      <>On Debian or Ubuntu, take the .deb package and install it with <code>sudo apt install ./Riff-linux-x64.deb</code></>,
      <>Anywhere else, take the AppImage. In the file's properties, allow it to run as a program, then open it.</>
    ]
  }
}

interface Props {
  newest: Newest
  best: Download | null
  /** They have just pressed Download. */
  next: boolean
  onClose: () => void
}

/** Every download, what the app adds, and how to get past the first-open warning. */
export function DownloadModal({ newest, best, next, onClose }: Props) {
  const [system, setSystem] = useState<System>(best?.system ?? 'mac')
  const close = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    close.current?.focus()
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      before?.focus()
    }
    // Only when it opens and closes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const none = newest === 'none'
  const adds = (
    <section>
      <h3>What it adds</h3>
      <ul>
        <li>AI backing music in any style, made on your own computer if it's strong enough.</li>
        <li>Writing with your ChatGPT plan, so you need no API key.</li>
        <li>A connector that lets your own Claude app or Codex write into the open song.</li>
        <li>Uploading a cover video to your YouTube channel.</li>
        <li>Songs and recordings in the app's own folder, where clearing your browser can't delete them.</li>
      </ul>
    </section>
  )
  const first = (
    <section>
      <h3>{next ? 'While it downloads: opening it the first time' : 'Opening it the first time'}</h3>
      {next && best?.system === 'mac' && <p>You're getting the one for a {best.name}. If that isn't yours, take the other one below.</p>}
      <div className="seg" role="group" aria-label="Your computer">
        {(Object.keys(FIRST) as System[]).map((s) => <button key={s} className={s === system ? 'on' : ''} aria-pressed={s === system} onClick={() => setSystem(s)}>{FIRST[s].name}</button>)}
      </div>
      <ol>{FIRST[system].steps.map((step, i) => <li key={i}>{step}</li>)}</ol>
      {system !== 'linux' && (
        <p>
          Why the warning? {system === 'mac' ? 'Apple' : 'Microsoft'} shows it for apps without a certificate, and those cost money every year. Riff is free and doesn't have one.{' '}
          Its <a href={REPO_URL} target="_blank" rel="noreferrer">code is public</a>, and every release lists checksums, so you can make sure your download is the real one.
        </p>
      )}
    </section>
  )

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal wide setup downloads" role="dialog" aria-modal="true" aria-label="Riff on your computer" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>Riff on your computer</h2>
          <span className="spacer" />
          <button ref={close} className="icon" onClick={onClose} title="Close" aria-label="Close"><CloseIcon /></button>
        </div>
        {next && first}
        {none ? (
          <p>
            It isn't out yet. It will be free, for Mac, Windows and Linux. Until then nearly everything works right here in your browser, and you can{' '}
            <a href={`${REPO_URL}#run-it`} target="_blank" rel="noreferrer">run the app from its code</a> if you know how.
          </p>
        ) : (
          <section>
            <h3>{typeof newest === 'object' ? `Version ${newest.version}` : 'Downloads'}</h3>
            <ul className="files">
              {DOWNLOADS.filter((d) => typeof newest !== 'object' || d.file in newest.files).map((d) => (
                <li key={d.file} className={d.file === best?.file ? 'on' : ''}>
                  <DownloadLink file={d} newest={newest} onGo={() => setSystem(d.system)}>{d.name}</DownloadLink>
                  {typeof newest === 'object' && <span>{megabytes(newest.files[d.file])}</span>}
                </li>
              ))}
            </ul>
            {best?.system === 'mac' && <p>Not sure which chip your Mac has? Apple menu, About This Mac. Macs since late 2020 have an M-series chip.</p>}
          </section>
        )}
        {adds}
        {!next && !none && first}
        <p className="downloads-foot">
          <a href={`${import.meta.env.BASE_URL}third-party-notices.txt`} target="_blank" rel="noreferrer">Licences and credits</a>
        </p>
      </div>
    </div>
  )
}
