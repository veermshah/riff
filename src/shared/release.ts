/** Everything a distributor asks for about a song. Saved with it. */
export interface ReleaseInfo {
  artist: string
}

export function normalizeRelease(raw: unknown): ReleaseInfo {
  const r = (raw ?? {}) as Record<string, unknown>
  return { artist: typeof r.artist === 'string' ? r.artist.slice(0, 120) : '' }
}
