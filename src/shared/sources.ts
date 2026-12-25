/** A page an answer was built on. */
export interface Source {
  title: string
  url: string
}

/** Each page once, and only ones a browser may open. */
export const once = (sources: Source[]): Source[] => {
  const seen = new Map<string, Source>()
  for (const s of sources) if (/^https?:\/\//i.test(s.url) && !seen.has(s.url)) seen.set(s.url, { url: s.url.slice(0, 500), title: s.title.replace(/\s+/g, ' ').trim().slice(0, 120) })
  return [...seen.values()]
}
