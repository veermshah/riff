import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { bestDownload, DOWNLOADS, isNewer, newestRelease, systemOf } from '@shared/downloads'
import { projectPaths } from '../src/main/argv'

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15'
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'

describe('choosing a download', () => {
  it('knows the visitor’s system, and that phones and tablets have none', () => {
    expect(systemOf(MAC)).toBe('mac')
    expect(systemOf(MAC, 5)).toBeNull() // an iPad
    expect(systemOf(WINDOWS, 10)).toBe('windows')
    expect(systemOf('Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0')).toBe('linux')
    expect(systemOf('Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/140.0.0.0 Mobile Safari/537.36')).toBeNull()
    expect(systemOf('Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) Chrome/140.0.0.0 Safari/537.36')).toBeNull()
  })

  it('picks the right chip when the browser tells, and the likelier one when it does not', () => {
    expect(bestDownload('mac').file).toBe('Riff-mac-arm64.dmg')
    expect(bestDownload('mac', 'x86').file).toBe('Riff-mac-x64.dmg')
    expect(bestDownload('windows').file).toBe('Riff-windows-x64.exe')
    expect(bestDownload('windows', 'arm').file).toBe('Riff-windows-arm64.exe')
    expect(bestDownload('linux', 'x86').file).toBe('Riff-linux-x64.AppImage')
  })

  it('links to the names electron-builder gives the files', () => {
    const config = readFileSync('electron-builder.yml', 'utf8')
    const names = [...config.matchAll(/artifactName: (\S+)/g)].map((m) => new RegExp(`^${m[1].replace('${arch}', '(arm64|x64)').replace('.${ext}', '\\.(dmg|exe|AppImage|deb)')}$`))
    expect(names).toHaveLength(3)
    for (const d of DOWNLOADS) expect(names.some((n) => n.test(d.file)), d.file).toBe(true)
  })
})

describe('releases', () => {
  it('takes the newest finished one', () => {
    const asset = { name: 'Riff-mac-arm64.dmg', size: 5 }
    expect(newestRelease([
      { tag_name: 'v0.9.0', draft: true }, { tag_name: 'v0.8.0', prerelease: true }, { tag_name: 'nightly' },
      { tag_name: 'v0.2.0', assets: [] }, { tag_name: 'v0.10.0', assets: [asset, { name: 3 }] }, null
    ])).toEqual({ version: '0.10.0', files: { 'Riff-mac-arm64.dmg': 5 } })
  })

  it('makes nothing of no releases or an error message', () => {
    expect(newestRelease([])).toBeNull()
    expect(newestRelease({ message: 'API rate limit exceeded' })).toBeNull()
  })

  it('compares versions as numbers', () => {
    expect(isNewer('0.10.0', '0.9.9')).toBe(true)
    expect(isNewer('1.0.0', '1.0.0')).toBe(false)
    expect(isNewer('0.1.0', '0.1.1')).toBe(false)
  })
})

describe('files on the command line', () => {
  it('finds project files, plain, relative or as file addresses', () => {
    const song = join(process.cwd(), 'my song.riff')
    expect(projectPaths(['--flag=a.riff', 'my song.riff', pathToFileURL(song).href, 'notes.txt', '.', 'old.RIFF.JSON', 'data.json'], process.cwd()))
      .toEqual([song, song, join(process.cwd(), 'old.RIFF.JSON')])
  })

  it('ignores addresses that lead nowhere', () => {
    expect(projectPaths(['file://%zz/a.riff'], '/')).toEqual([])
  })
})
