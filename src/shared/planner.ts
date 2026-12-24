/** What a song is about, worked out from the musician's notes. Saved with the song. */
export interface SongIdea {
  theme: string
}

export function normalizeIdea(raw: unknown): SongIdea | undefined {
  const r = (raw ?? {}) as Record<string, unknown>
  return typeof r.theme === 'string' && r.theme.trim() ? { theme: r.theme.slice(0, 1000) } : undefined
}
