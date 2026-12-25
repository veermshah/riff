// Opens the packed app from release/ on the computer this runs on, makes some
// sound with it and closes it again. A release isn't published if this fails.

import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { openApp, until, wait } from './open-app.mjs'

const release = resolve('release')
const found = {
  darwin: [process.arch === 'arm64' ? 'mac-arm64/Riff.app/Contents/MacOS/Riff' : 'mac/Riff.app/Contents/MacOS/Riff'],
  win32: ['win-unpacked/Riff.exe'],
  linux: ['linux-unpacked/riff-studio']
}[process.platform].map((x) => join(release, x)).find(existsSync)
if (!found) throw new Error('There is no packed app in release/ for this computer.')

const app = await openApp(found)
try {
  await app.evaluate("[...document.querySelectorAll('button')].find((b) => /Hear a demo/.test(b.textContent)).click()")
  await until('the demo song', 20, () => app.evaluate("document.querySelectorAll('.track').length > 1"))
  // It starts by itself.
  await wait(1500)
  // The meters only move when there is sound.
  await app.evaluate("[...document.querySelectorAll('.tabs button')].find((b) => b.textContent === 'Mix').click()")
  const loud = await until('sound', 15, () => app.evaluate("[...document.querySelectorAll('.strip-level i')].some((e) => { const m = /scaleX\\(([\\d.]+)/.exec(e.style.transform); return m && +m[1] > 0.05 })"))
  // Turning tones past the middle, faster than they can follow, while it plays.
  await app.evaluate("document.querySelector('.strip-more').click()")
  const knobs = await until('the tone knobs', 10, () => app.evaluate("document.querySelectorAll('.strip-knobs input[min=\"-15\"]').length"))
  await app.evaluate(`(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    for (let i = 0; i < 40; i++) {
      const knob = document.querySelectorAll('.strip-knobs input[min="-15"]')[i % ${knobs}]
      set.call(knob, i % 4 < 2 ? 9 : -9)
      knob.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise((r) => setTimeout(r, 12))
    }
  })()`)
  await until('the song to be there still', 5, () => app.evaluate("!document.querySelector('.rescue') && document.querySelectorAll('.strip-row').length > 1"))
  const facts = await app.evaluate("({ desktop: navigator.userAgent.match(/Electron\\/[\\d.]+/)?.[0], tabs: [...document.querySelectorAll('.tabs button')].map((b) => b.textContent).join(' ') })")
  console.log(`${process.platform} ${process.arch}: opened, played a song (${loud ? 'meters move' : 'silent'}), ${facts.tabs}, ${facts.desktop}`)
} catch (err) {
  console.error(app.said().slice(-3000))
  throw err
} finally {
  app.child.kill()
}
process.exit(0)
