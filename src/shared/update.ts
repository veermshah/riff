// Which file brings an installed Riff up to date, and how to tell it is the
// real one. The app isn't signed, so what is checked is that the file is byte
// for byte what GitHub says was released.

import { REPO_URL, type Release } from './downloads'

export interface Update {
  version: string
  file: string
  url: string
  size: number
  /** SHA-256, in hexadecimal. */
  digest: string
}

export interface Installed {
  platform: string
  arch: string
  /** Riff runs from this AppImage; a Debian package has none, and is updated by hand. */
  appImage?: string
  /** An Intel Riff on an Apple chip: the next one can be the right kind. */
  translated?: boolean
}

export function fileFor({ platform, arch, appImage, translated }: Installed): string | null {
  const chip = translated ? 'arm64' : arch
  if (chip !== 'x64' && chip !== 'arm64') return null
  if (platform === 'darwin') return `Riff-mac-${chip}.zip`
  if (platform === 'win32') return `Riff-windows-${chip}.exe`
  return platform === 'linux' && appImage && chip === 'x64' ? 'Riff-linux-x64.AppImage' : null
}

/** What to fetch, or null when this release has nothing for this computer that can be checked. */
export function updateFrom(release: Release, installed: Installed, base = REPO_URL): Update | null {
  const file = fileFor(installed)
  const found = file ? release.files[file] : undefined
  const digest = file ? release.digests?.[file] : undefined
  if (!file || !found || !digest) return null
  return { version: release.version, file, url: `${base}/releases/download/v${release.version}/${file}`, size: found, digest }
}
