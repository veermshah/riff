// Two windows with the same song open would keep overwriting each other, so one
// window holds a song at a time. The others can look, or take it over.

let mine: { id: string; release: () => void } | null = null
let asking: { id: string; answer: Promise<boolean> } | null = null
const watchers = new Set<(id: string) => void>()

export const isMine = (id: string) => !navigator.locks || mine?.id === id

/** Hold a song in this window. Resolves to false when another window has it, unless `take` is set. */
export function holdSong(id: string, take = false): Promise<boolean> {
  if (isMine(id)) return Promise.resolve(true)
  if (asking?.id === id && !take) return asking.answer
  mine?.release()
  mine = null
  const answer = new Promise<boolean>((resolve) => {
    navigator.locks.request(`riff-song-${id}`, take ? { steal: true } : { ifAvailable: true }, (lock) => {
      if (!lock) return resolve(false)
      return new Promise<void>((release) => {
        mine = { id, release }
        resolve(true)
      })
    }).catch((err: Error) => {
      if (err.name !== 'AbortError') {
        // No locks to be had here at all, so there is nothing to wait for.
        mine = { id, release: () => {} }
        return resolve(true)
      }
      if (mine?.id === id) mine = null
      for (const w of watchers) w(id)
    })
  })
  asking = { id, answer }
  void answer.then(() => { if (asking?.answer === answer) asking = null })
  return answer
}

/** Called when another window takes a song over. */
export const onSongTaken = (cb: (id: string) => void) => {
  watchers.add(cb)
  return () => { watchers.delete(cb) }
}
