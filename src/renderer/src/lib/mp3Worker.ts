// MP3 encoding with LAME, away from the page.
import { Mp3Encoder } from '@breezystack/lamejs'
import { FRAME, id3, infoFrame } from '@shared/codecs/mp3'
import { quantize } from '@shared/codecs/pcm'
import type { AudioJobs, WorkerNote } from './audioJobs'

const KBPS = 320

function encode({ channels, sampleRate, tags }: AudioJobs['mp3'][0], progress: (done: number) => void): Uint8Array {
  const n = channels[0].length
  const [l, r] = [channels[0], channels[1] ?? channels[0]].map((c, i) => Int16Array.from(quantize([c], 16, true, i + 1)[0]))
  const lame = new Mp3Encoder(2, sampleRate, KBPS)
  const parts: Uint8Array[] = []
  const keep = (b: Uint8Array) => { if (b.length) parts.push(new Uint8Array(b.buffer, b.byteOffset, b.length)) }
  for (let from = 0, k = 0; from < n; from += FRAME, k++) {
    keep(lame.encodeBuffer(l.subarray(from, from + FRAME), r.subarray(from, from + FRAME)))
    if (k % 200 === 0) progress(from / n)
  }
  // Silence pushes the last real sound out of the encoder.
  keep(lame.flush())
  const bytes = parts.reduce((a, p) => a + p.length, 0)
  const head = new Uint8Array(4)
  for (let i = 0, k = 0; i < 4 && k < parts.length; k++) for (const v of parts[k]) if (i < 4) head[i++] = v
  // Every frame at this bitrate is as long as its header says, give or take the padding byte.
  const frames = Math.round(bytes / ((144000 * KBPS) / sampleRate))
  const front = [id3(tags), infoFrame(head, frames, bytes, n)]
  const out = new Uint8Array(bytes + front[0].length + front[1].length)
  let at = 0
  for (const p of [...front, ...parts]) {
    out.set(p, at)
    at += p.length
  }
  return out
}

const post = (note: WorkerNote, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(note, transfer)

self.onmessage = (e: MessageEvent<{ input: AudioJobs['mp3'][0] }>) => {
  try {
    const result = encode(e.data.input, (progress) => post({ progress }))
    post({ result }, [result.buffer])
  } catch (err) {
    post({ error: err instanceof Error ? err.message : String(err) })
  }
}
