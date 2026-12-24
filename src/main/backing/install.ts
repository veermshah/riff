import { app, dialog, type BrowserWindow } from 'electron'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { statfs } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, join, sep } from 'node:path'
import type { Computer, Done } from '@shared/backingCalls'
import { config, saveConfig } from './config'

// Starting a copy of ACE-Step the musician installed. They choose its folder
// in the system's own dialog, and only ACE-Step's own start script is ever run.

const system: Computer['system'] = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'mac' : 'linux'

const SCRIPTS: Record<Computer['system'], Partial<Record<Computer['graphics'], string>> & { unknown: string }> = {
  windows: { unknown: 'start_api_server.bat', amd: 'start_api_server_rocm.bat', intel: 'start_api_server_xpu.bat' },
  mac: { unknown: 'start_api_server_macos.sh' },
  linux: { unknown: 'start_api_server.sh', amd: 'start_api_server_rocm.sh' }
}

const VENDORS: Record<number, Computer['graphics']> = { 0x10de: 'nvidia', 0x1002: 'amd', 0x1022: 'amd', 0x8086: 'intel', 0x106b: 'apple' }
let graphics: Computer['graphics'] | null = null

/** The best graphics card in this computer, by maker. */
async function graphicsCard(): Promise<Computer['graphics']> {
  if (graphics) return graphics
  const info = (await app.getGPUInfo('basic').catch(() => null)) as { gpuDevice?: { vendorId: number }[] } | null
  const found = (info?.gpuDevice ?? []).map((d) => VENDORS[d.vendorId])
  graphics = (['nvidia', 'apple', 'amd', 'intel'] as const).find((v) => found.includes(v)) ?? (system === 'mac' && process.arch === 'arm64' ? 'apple' : 'unknown')
  return graphics
}

export async function computer(): Promise<Computer> {
  const disk = await statfs(homedir()).catch(() => null)
  return { system, graphics: await graphicsCard(), freeGb: disk ? Math.floor((disk.bavail * disk.bsize) / 1e9) : null, folder: config().folder }
}

/** The start script in a folder, if this really is ACE-Step. */
export function startScript(folder: string, card: Computer['graphics'], on: Computer['system'] = system): string | null {
  const names = [SCRIPTS[on][card], SCRIPTS[on].unknown].filter((n): n is string => !!n)
  try {
    const root = realpathSync(folder)
    if (!existsSync(join(root, 'acestep', 'api_server.py'))) return null
    for (const name of names) {
      const path = join(root, name)
      // A link to somewhere else isn't ACE-Step's script.
      if (existsSync(path) && statSync(path).isFile() && realpathSync(path).startsWith(root + sep)) return path
    }
  } catch {
    /* the folder is gone */
  }
  return null
}

export async function pickFolder(win: BrowserWindow | null): Promise<Done> {
  const opts = { title: 'Where is ACE-Step?', buttonLabel: 'Use this folder', properties: ['openDirectory' as const] }
  const res = await (win ? dialog.showOpenDialog(win, opts) : dialog.showOpenDialog(opts))
  const folder = res.filePaths[0]
  if (res.canceled || !folder) return { ok: false, message: '' }
  if (!startScript(folder, await graphicsCard())) return { ok: false, message: "That folder doesn't have ACE-Step in it. Choose the one with start_api_server inside." }
  // The Windows command line treats these characters as its own.
  if (system === 'windows' && /[%!^&"]/.test(folder)) return { ok: false, message: 'Windows cannot start programs from a folder with %, !, ^ or & in its name. Move ACE-Step somewhere else.' }
  saveConfig({ folder })
  return { ok: true, message: '' }
}

let child: ChildProcess | null = null
let said = ''
let failure = ''

export const isStarted = () => !!child
/** Why the copy Riff started stopped by itself. */
export const startFailure = () => failure

export async function start(): Promise<Done> {
  if (child) return { ok: true, message: '' }
  const { folder } = config()
  const script = folder && startScript(folder, await graphicsCard())
  if (!folder || !script) {
    if (folder) saveConfig({ folder: null })
    return { ok: false, message: 'ACE-Step is no longer in that folder. Choose it again.' }
  }
  said = ''
  failure = ''
  const [command, args] = system === 'windows' ? ['cmd.exe', ['/d', '/c', script.split(sep).at(-1)!]] : ['/bin/bash', [script]]
  // Apps opened from the Dock don't get the terminal's search path, where the script looks for its tools.
  const extra = system === 'windows' ? [] : ['/opt/homebrew/bin', '/usr/local/bin']
  const run = spawn(command, args, {
    cwd: folder, detached: system !== 'windows', windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, PATH: [process.env.PATH, ...extra].filter(Boolean).join(delimiter) }
  })
  child = run
  // It may ask whether to update or install something. Those are decisions for the musician, not for Riff.
  run.stdin.on('error', () => {})
  run.stdin.write('N\nN\nN\n')
  const listen = (d: Buffer) => { said = (said + d.toString()).slice(-4000) }
  run.stdout.on('data', listen)
  run.stderr.on('data', listen)
  run.on('error', (err) => { said += err.message })
  run.on('close', () => {
    if (child !== run) return
    child = null
    failure = whyStopped(said)
  })
  return { ok: true, message: '' }
}

export function whyStopped(output: string): string {
  if (/uv package manager not found|please install uv/i.test(output)) return 'ACE-Step needs a small helper called uv first. Start ACE-Step once yourself with the steps below and answer Y when it asks.'
  if (/address already in use|only one usage of each socket address|10048/i.test(output)) return 'Something else on this computer is using ACE-Step\'s place (port 8001). Restart the computer and try again.'
  if (/no space left|not enough space/i.test(output)) return 'The disk is full. Free up some space and start it again.'
  if (/failed to setup environment|network|connection/i.test(output)) return "ACE-Step couldn't finish setting itself up. Check your internet connection and start it again."
  return 'ACE-Step stopped while starting. Start it yourself with the steps below to see what it says.'
}

/** Stop the copy Riff started, with everything it started in turn. */
export function stop() {
  const run = child
  child = null
  if (!run?.pid) return
  try {
    if (system === 'windows') spawnSync('taskkill', ['/pid', String(run.pid), '/T', '/F'], { windowsHide: true })
    else process.kill(-run.pid, 'SIGTERM')
  } catch {
    /* already gone */
  }
}
