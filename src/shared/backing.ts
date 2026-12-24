/** How a piece of audio was generated, kept for AI disclosures and for making more like it. */
export interface AiSource {
  engine: string
  prompt: string
}

export function normalizeSource(raw: unknown): AiSource | undefined {
  const r = (raw ?? {}) as Record<string, unknown>
  return typeof r.engine === 'string' && r.engine ? { engine: r.engine.slice(0, 60), prompt: typeof r.prompt === 'string' ? r.prompt.slice(0, 2000) : '' } : undefined
}
