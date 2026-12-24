import { useState } from 'react'
import type { BackingStatus, Computer } from '@shared/backingCalls'
import { api } from '../lib/api'

interface Props {
  status: BackingStatus
  onCheck: () => Promise<void>
}

const WINDOWS = 'https://files.acemusic.ai/acemusic/win/ACE-Step-1.5.7z'
const MAC = 'https://files.acemusic.ai/acemusic/mac/ACE-Step-1.5.zip'
const GUIDE = 'https://github.com/ace-step/ACE-Step-1.5/blob/main/docs/en/INSTALL.md'
const Out = ({ href, children }: { href: string; children: string }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>

/** Rough room for the program and the model it downloads, in GB. */
const ROOM: Record<Computer['system'], number> = { windows: 20, mac: 15, linux: 20 }

function fitness({ system, graphics }: Computer): string {
  if (system === 'mac') return graphics === 'apple' ? 'This Mac has an Apple chip, so it can run it.' : 'It needs a Mac with an Apple chip (M1 or newer). Older Macs are too slow for it.'
  const need = 'It needs one with at least 4 GB of memory of its own, and 8 GB is more comfortable.'
  if (graphics === 'nvidia') return `This computer has an NVIDIA graphics card, which suits it best. ${need}`
  if (graphics === 'amd') return `This computer has an AMD graphics card. That can work, with more setting up. ${need}`
  if (graphics === 'intel') return 'This computer seems to have only Intel graphics. Arc cards can run it. Built-in graphics are too slow for it, so the online demo may suit you better.'
  return `Riff can't tell which graphics card this computer has. ${need} Without one it works, but very slowly.`
}

/** How to get ACE-Step running, one step at a time, for the computer Riff is on. */
export function BackingSetup({ status, onCheck }: Props) {
  const { computer, starting, address } = status
  const { system, freeGb, folder } = computer
  const [said, setSaid] = useState('')
  const [checking, setChecking] = useState(false)
  const [where, setWhere] = useState(address)

  const run = async (call: () => Promise<{ ok: boolean; message: string }>) => {
    setSaid('')
    const { message } = await call()
    setSaid(message)
    await onCheck()
  }
  const check = async () => {
    setSaid('')
    setChecking(true)
    await onCheck()
    setChecking(false)
    // Only seen when the answer was no: otherwise this whole guide makes way.
    setSaid('Not there yet. Wait until its window says the server is running, then check again.')
  }
  const desktop = api.desktop!

  return (
    <div className="backing-setup">
      <p>
        Backing music is made by <Out href="https://github.com/ace-step/ACE-Step-1.5">ACE-Step 1.5</Out>, a free music model that runs on your own computer.
        There is nothing to pay, and your music stays with you. {fitness(computer)}{' '}
        It also needs about {ROOM[system]} GB of disk space{freeGb === null ? '.' : freeGb < ROOM[system] ? `, and only ${freeGb} GB is free. Make some room first.` : `. You have ${freeGb} GB free.`}
      </p>

      {starting ? (
        <div className="setup-row">
          <span className="vocal-status" role="status"><span className="spinner" /> ACE-Step is starting. That takes a minute or two, and longer the first time.</span>
          <button onClick={() => void run(async () => { await desktop.call('backing:stop'); return { ok: true, message: '' } })}>Stop it</button>
        </div>
      ) : folder ? (
        <>
          <div className="setup-row">
            <button className="primary" onClick={() => void run(() => desktop.call('backing:start'))}>Start ACE-Step</button>
            <button onClick={() => void check()} disabled={checking}>{checking ? 'Checking…' : 'Check again'}</button>
            <span className="backing-path">In {folder}. <button className="link" onClick={() => void run(() => desktop.call('backing:pickFolder'))}>Choose another folder</button></span>
          </div>
        </>
      ) : (
        <>
          <ol>
            {system === 'windows' && (
              <>
                <li><Out href={WINDOWS}>Download ACE-Step for Windows</Out> (2.4 GB). For an AMD or Intel card, follow <Out href={GUIDE}>its own guide</Out> instead.</li>
                <li>Unpack it with <Out href="https://www.7-zip.org">7-Zip</Out> into a folder with a short, plain name, such as C:\ACE-Step.</li>
                <li>Press “Choose its folder” below, and Riff starts it for you. Or open <code>start_api_server.bat</code> in that folder yourself. If it asks whether to update, type N.</li>
              </>
            )}
            {system === 'mac' && (
              <>
                <li><Out href={MAC}>Download ACE-Step for Mac</Out> (0.5 GB) and double-click it to unpack it.</li>
                <li>Open the Terminal app, paste this line and press Return. If it asks to install uv, type Y.
                  <Copyable text="cd ~/Downloads/ACE-Step-1.5 && chmod +x start_api_server_macos.sh && ./start_api_server_macos.sh" />
                </li>
                <li>Next time, press “Choose its folder” below and Riff starts it for you.</li>
              </>
            )}
            {system === 'linux' && (
              <>
                <li>Open a terminal and paste this line. If it asks to install uv, type Y.
                  <Copyable text="git clone https://github.com/ace-step/ACE-Step-1.5.git && cd ACE-Step-1.5 && ./start_api_server.sh" />
                </li>
                <li>Next time, press “Choose its folder” below and Riff starts it for you.</li>
              </>
            )}
            <li>The first song takes a while, because the model itself (about 10 GB) is downloaded then. That happens only once.</li>
          </ol>
          <div className="setup-row">
            <button className="primary" onClick={() => void check()} disabled={checking}>{checking ? 'Checking…' : 'Check again'}</button>
            <button onClick={() => void run(() => desktop.call('backing:pickFolder'))}>Choose its folder…</button>
          </div>
        </>
      )}
      {(said || status.problem) && <p className="error-text" role="status">{said || status.problem}</p>}

      <details className="fold">
        <summary>It runs somewhere else</summary>
        <p>Another computer in your home can do the work. Give its address here. Your song is sent to that computer.</p>
        <form className="setup-row" onSubmit={(e) => { e.preventDefault(); void run(() => desktop.call('backing:address', where)) }}>
          <input value={where} onChange={(e) => setWhere(e.target.value)} aria-label="Address of ACE-Step" spellCheck={false} />
          <button type="submit">Use this address</button>
          {address !== 'http://127.0.0.1:8001' && <button type="button" className="link" onClick={() => { setWhere('http://127.0.0.1:8001'); void run(() => desktop.call('backing:address', '')) }}>Back to this computer</button>}
        </form>
      </details>
    </div>
  )
}

function Copyable({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  const copy = () => void navigator.clipboard.writeText(text).then(() => {
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }, () => {})
  return (
    <span className="backing-code">
      <code>{text}</code>
      <button onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
    </span>
  )
}
