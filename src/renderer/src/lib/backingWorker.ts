// Lining music up with the song takes a second or two, so it happens off the main thread.
import { fitToSong, type FitJob } from '@shared/dsp/fit'

self.onmessage = (e: MessageEvent<FitJob>) => {
  const me = self as unknown as Worker
  try {
    const fit = fitToSong(e.data)
    me.postMessage({ ok: true, fit }, fit.channels.map((c) => c.buffer))
  } catch (err) {
    me.postMessage({ ok: false, error: String(err) })
  }
}
