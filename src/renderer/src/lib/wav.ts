import { quantize } from '@shared/codecs/pcm'

/** Encode channel data as a PCM WAV file. */
export function encodeWav(channels: Float32Array[], sampleRate: number, bits: 16 | 24 = 16, dither = false): Uint8Array {
  const numCh = Math.max(1, channels.length)
  const frames = channels[0]?.length ?? 0
  const width = bits / 8
  const dataBytes = frames * numCh * width
  const out = new Uint8Array(44 + dataBytes + (dataBytes & 1)) // chunks end on even bytes
  const v = new DataView(out.buffer)
  const str = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i))
  }
  str(0, 'RIFF')
  v.setUint32(4, out.length - 8, true)
  str(8, 'WAVE')
  str(12, 'fmt ')
  v.setUint32(16, 16, true) // fmt chunk size
  v.setUint16(20, 1, true) // PCM
  v.setUint16(22, numCh, true)
  v.setUint32(24, sampleRate, true)
  v.setUint32(28, sampleRate * numCh * width, true)
  v.setUint16(32, numCh * width, true)
  v.setUint16(34, bits, true)
  str(36, 'data')
  v.setUint32(40, dataBytes, true)
  // One channel at a time, so a long song never needs a second copy of itself.
  channels.forEach((x, c) => {
    const [whole] = quantize([x], bits, dither, c + 1)
    for (let i = 0, o = 44 + c * width; i < frames; i++, o += numCh * width) {
      const s = whole[i]
      out[o] = s
      out[o + 1] = s >> 8
      if (bits === 24) out[o + 2] = s >> 16
    }
  })
  return out
}
