import * as Tone from 'tone'
import captureUrl from '../worklets/capture?worker&url'
import compressorUrl from '../worklets/compressor?worker&url'
import tuneUrl from '../worklets/tune?worker&url'
import masterUrl from '../worklets/master?worker&url'

// Code that runs on the audio thread. The files are served next to the app
// because the page's security policy only runs scripts from there.

/**
 * The browser's own context, under the wrapper Tone puts around it. The wrapper
 * would run worklets from a blob, which the page's security policy blocks.
 */
export function nativeOf(ctx: Tone.BaseContext): BaseAudioContext {
  const raw = ctx.rawContext as unknown as BaseAudioContext & { _nativeContext?: BaseAudioContext }
  return raw._nativeContext ?? raw
}

const FILES = { capture: captureUrl, compressor: compressorUrl, master: masterUrl, tune: tuneUrl }
const added = new WeakMap<object, Map<string, Promise<void>>>()

/** Make a processor available on a context (once per context). */
export function loadWorklet(ctx: Tone.BaseContext, name: keyof typeof FILES): Promise<void> {
  const raw = nativeOf(ctx)
  let mine = added.get(raw)
  if (!mine) added.set(raw, (mine = new Map()))
  let p = mine.get(name)
  if (!p) {
    p = raw.audioWorklet
      ? raw.audioWorklet.addModule(new URL(FILES[name], document.baseURI).href)
      : Promise.reject(new Error('This browser is missing a feature Riff needs for audio. Try Chrome, Edge or Safari over https.'))
    p.catch(() => mine.delete(name))
    mine.set(name, p)
  }
  return p
}
