// Opens a packed or installed Riff the way a musician would, and waits until
// the start screen is there. Used by try-app.mjs and try-update.mjs.

import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const wait = (ms) => new Promise((r) => setTimeout(r, ms))

/** Ask again and again until there is an answer. */
export async function until(what, seconds, ask) {
  const end = Date.now() + seconds * 1000
  for (;;) {
    const answer = await ask().catch(() => null)
    if (answer) return answer
    if (Date.now() > end) throw new Error(`Waited ${seconds} s for ${what}.`)
    await wait(500)
  }
}

/** Run something in Riff's window. */
async function inPage(url, expression) {
  const ws = new WebSocket(url)
  await new Promise((r, no) => { ws.onopen = r; ws.onerror = () => no(new Error('The window did not answer.')) })
  try {
    return await new Promise((r, no) => {
      ws.onmessage = (e) => {
        const m = JSON.parse(e.data)
        if (m.id !== 1) return
        if (m.result?.exceptionDetails) no(new Error(m.result.exceptionDetails.exception?.description ?? 'It threw.'))
        else r(m.result?.result?.value)
      }
      // It may close because of what it was asked to do.
      ws.onclose = () => no(new Error('The window closed.'))
      ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true, userGesture: true } }))
    })
  } finally {
    ws.close()
  }
}

/** Connect to a Riff that listens on this port, however it was started. */
export async function connect(port, seconds = 60) {
  const page = async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
  const target = await until('the window', seconds, page)
  const evaluate = (expression) => inPage(target.webSocketDebuggerUrl, expression)
  // The last song opens again by itself; without one there is the start screen.
  await until('the first screen', seconds, () => evaluate("!!document.querySelector('.start h1, .tabs')"))
  return { evaluate }
}

export async function openApp(program, { port = 9345, data = mkdtempSync(join(tmpdir(), 'riff-try-')) } = {}) {
  const args = [`--remote-debugging-port=${port}`, `--user-data-dir=${data}`, '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])]
  let said = ''
  const child = spawn(program, args, { stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.on('data', (d) => (said += d))
  child.stderr.on('data', (d) => (said += d))
  child.on('error', (err) => (said += err.message))
  const gone = new Promise((r) => child.on('exit', r))
  try {
    return { ...(await connect(port)), child, gone, data, args, said: () => said }
  } catch (err) {
    child.kill()
    throw new Error(`${err.message}\n${said.slice(-3000)}`)
  }
}
