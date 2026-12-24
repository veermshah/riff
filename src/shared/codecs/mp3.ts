// What goes around the sound in an MP3 file: the title and artist, and a first
// frame telling players how much silence the format added at either end.

function textFrame(id: string, text: string): number[] {
  // UTF-16 with its byte order mark: every player reads it, in any alphabet.
  const body = [1, 0xff, 0xfe]
  for (let i = 0; i < text.length; i++) body.push(text.charCodeAt(i) & 255, text.charCodeAt(i) >> 8)
  const n = body.length
  return [...Array.from(id, (c) => c.charCodeAt(0)), (n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255, 0, 0, ...body]
}

/** An ID3v2.3 tag, or nothing when there is nothing to say. */
export function id3(tags: { title?: string; artist?: string }): Uint8Array {
  const frames = [...(tags.title ? textFrame('TIT2', tags.title) : []), ...(tags.artist ? textFrame('TPE1', tags.artist) : [])]
  if (!frames.length) return new Uint8Array(0)
  const n = frames.length
  return Uint8Array.from([0x49, 0x44, 0x33, 3, 0, 0, (n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127, ...frames])
}

/** Samples in one MP3 frame. */
export const FRAME = 1152
/** Silence the encoder puts in front, in samples. */
export const ENCODER_DELAY = 576

const crcTable = Uint16Array.from({ length: 256 }, (_, i) => {
  for (let k = 0; k < 8; k++) i = i & 1 ? (i >> 1) ^ 0xa001 : i >> 1
  return i
})

/**
 * The "Info" frame. Players that know it cut the added silence, so a song is
 * exactly as long as it was. `first` is the first real frame, whose settings it copies.
 */
export function infoFrame(first: Uint8Array, frames: number, audioBytes: number, samples: number): Uint8Array {
  const out = new Uint8Array(frameLength(first))
  out.set(first.subarray(0, 4))
  out[1] |= 1 // no checksum
  out[2] &= ~2 // no padding byte
  const v = new DataView(out.buffer)
  const text = (at: number, s: string) => { for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i) }
  const at = (out[3] >> 6) === 3 ? 21 : 36
  text(at, 'Info')
  v.setUint32(at + 4, 15) // frames, bytes, table of contents, quality
  v.setUint32(at + 8, frames)
  v.setUint32(at + 12, audioBytes + out.length)
  for (let i = 0; i < 100; i++) out[at + 16 + i] = Math.floor((i * 256) / 100)
  v.setUint32(at + 116, 100)
  const lame = at + 120
  text(lame, 'LAME3.98r')
  out[lame + 9] = 1 // constant bitrate
  out[lame + 10] = 200 // lowpass, hundreds of Hz
  const end = Math.max(0, frames * FRAME - ENCODER_DELAY - samples)
  out[lame + 20] = 255
  out[lame + 21] = ENCODER_DELAY >> 4
  out[lame + 22] = ((ENCODER_DELAY & 15) << 4) | (end >> 8)
  out[lame + 23] = end & 255
  v.setUint32(lame + 28, audioBytes + out.length)
  let crc = 0
  for (let i = 0; i < lame + 34; i++) crc = (crc >> 8) ^ crcTable[(crc ^ out[i]) & 255]
  v.setUint16(lame + 34, crc)
  return out
}

const KBPS = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
const HZ = [44100, 48000, 32000]

/** Bytes in the MPEG-1 Layer III frame that starts with this header, without its padding byte. */
function frameLength(h: Uint8Array): number {
  return Math.floor((144000 * KBPS[h[2] >> 4]) / HZ[(h[2] >> 2) & 3])
}
