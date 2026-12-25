/** 83.4 -> "1:23" */
export const clock = (seconds: number) => `${Math.floor(Math.round(seconds) / 60)}:${String(Math.round(seconds) % 60).padStart(2, '0')}`

/** "just now", "5 min ago", "yesterday", "3 Dec" */
export function ago(time: number, now = Date.now()): string {
  const min = Math.round((now - time) / 60000)
  if (min < 1) return 'just now'
  if (min < 60) return `${min} min ago`
  if (min < 24 * 60) return `${Math.round(min / 60)} h ago`
  if (min < 48 * 60) return 'yesterday'
  return new Date(time).toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(min > 300 * 24 * 60 ? { year: 'numeric' as const } : {}) })
}
