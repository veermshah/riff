// Where the desktop app comes from. The file names match `artifactName` in
// electron-builder.yml and never carry a version, so these links always lead
// to the newest release.

export const REPO_URL = 'https://github.com/veermshah/riff'
export const RELEASES_URL = `${REPO_URL}/releases/latest`
/** A list, so that "nothing released yet" is an empty list and not an error. */
export const RELEASES_API = 'https://api.github.com/repos/veermshah/riff/releases?per_page=10'

export type System = 'mac' | 'windows' | 'linux'

export interface Download {
  file: string
  system: System
  /** Which computers it's for, as their owner would say it. */
  name: string
  /** Only for Macs and Windows, where the kind of chip matters. */
  chip?: 'arm64' | 'x64'
}

export const DOWNLOADS: Download[] = [
  { file: 'Riff-mac-arm64.dmg', system: 'mac', chip: 'arm64', name: 'Mac with an M-series chip' },
  { file: 'Riff-mac-x64.dmg', system: 'mac', chip: 'x64', name: 'Mac with an Intel chip' },
  { file: 'Riff-windows-x64.exe', system: 'windows', chip: 'x64', name: 'Windows' },
  { file: 'Riff-windows-arm64.exe', system: 'windows', chip: 'arm64', name: 'Windows on ARM' },
  { file: 'Riff-linux-x64.AppImage', system: 'linux', name: 'Linux AppImage' },
  { file: 'Riff-linux-x64.deb', system: 'linux', name: 'Debian and Ubuntu package' }
]

export const downloadUrl = (file: string) => `${RELEASES_URL}/download/${file}`

/** The visitor's system, or null on phones, tablets and anything Riff isn't built for. */
export function systemOf(userAgent: string, touchPoints = 0): System | null {
  if (/Android|iPhone|iPad|iPod|CrOS|Mobile/i.test(userAgent)) return null
  // An iPad says it is a Mac, but no Mac has a touch screen.
  if (/Macintosh|Mac OS X/i.test(userAgent)) return touchPoints > 1 ? null : 'mac'
  if (/Windows/i.test(userAgent)) return 'windows'
  if (/Linux|X11/i.test(userAgent)) return 'linux'
  return null
}

/** The download to offer first. Safari never says which chip a Mac has, so the newer kind wins. */
export function bestDownload(system: System, arch = ''): Download {
  const chip = /arm/i.test(arch) ? 'arm64' : /x86/i.test(arch) ? 'x64' : system === 'mac' ? 'arm64' : 'x64'
  const mine = DOWNLOADS.filter((d) => d.system === system)
  return mine.find((d) => d.chip === chip) ?? mine[0]
}

export interface Release {
  /** Without the leading v. */
  version: string
  /** Size in bytes of each file it has. */
  files: Record<string, number>
  /** SHA-256 of each file, where GitHub gives one. */
  digests?: Record<string, string>
}

/** The newest finished release in GitHub's answer, or null when there is none. */
export function newestRelease(answer: unknown): Release | null {
  if (!Array.isArray(answer)) return null
  let newest: Release | null = null
  for (const r of answer as { tag_name?: unknown; draft?: unknown; prerelease?: unknown; assets?: unknown }[]) {
    if (!r || typeof r !== 'object' || r.draft || r.prerelease || typeof r.tag_name !== 'string') continue
    const version = r.tag_name.replace(/^v/, '')
    if (!/^\d+\.\d+\.\d+$/.test(version) || (newest && !isNewer(version, newest.version))) continue
    const files: Record<string, number> = {}
    const digests: Record<string, string> = {}
    for (const a of (Array.isArray(r.assets) ? r.assets : []) as { name?: unknown; size?: unknown; digest?: unknown }[]) {
      if (typeof a?.name !== 'string' || typeof a.size !== 'number') continue
      files[a.name] = a.size
      const sha = /^sha256:([0-9a-f]{64})$/.exec(String(a.digest))?.[1]
      if (sha) digests[a.name] = sha
    }
    newest = { version, files, ...(Object.keys(digests).length ? { digests } : {}) }
  }
  return newest
}

/** Is version a newer than b? Both like 1.2.3. */
export function isNewer(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split('.').map((n) => parseInt(n, 10) || 0))
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0)
  return false
}
