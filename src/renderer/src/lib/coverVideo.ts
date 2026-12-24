import { PALETTES, normalizeDesign } from '@shared/cover'
import type { StoredAudio } from './audio'
import { peaksOf, PEAKS_PER_SECOND } from './audio'
import { audioJob, type Control } from './audioJobs'
import type { SavedCover } from './releaseStore'

// A video for YouTube: the cover on its own ink, with the whole master as sound.

const [W, H] = [1920, 1080]
/** Opus only knows this rate, and YouTube asks for it. */
const RATE = 48000
const SIDE = 860

export type Motion = 'moving' | 'still'
const FPS: Record<Motion, number> = { moving: 24, still: 5 }

/** How loud the song is around each frame, 0..1, without the flicker of single peaks. */
function pulse(audio: StoredAudio, fps: number, frames: number): Float32Array {
  const peaks = peaksOf(audio)
  const out = new Float32Array(frames)
  let level = 0
  for (let i = 0; i < frames; i++) {
    const from = Math.floor((i / fps) * PEAKS_PER_SECOND)
    let sum = 0
    let n = 0
    for (let j = Math.max(0, from - 6); j < Math.min(peaks.length, from + 10); j++, n++) sum += peaks[j]
    const now = n ? sum / n : 0
    // Quick to swell, slow to sink.
    level += (now - level) * (now > level ? 0.35 : 0.08)
    out[i] = level
  }
  const top = out.reduce((a, b) => Math.max(a, b), 0.05)
  return out.map((v) => v / top)
}

/** The cover in the middle, on a field of printed dots that breathes with the music. */
function painter(g: OffscreenCanvasRenderingContext2D, cover: ImageBitmap, palette: string) {
  const { dark, light, paper } = PALETTES.find((p) => p.id === palette) ?? PALETTES[0]
  const [x, y] = [(W - SIDE) / 2, (H - SIDE) / 2]
  const cell = 30
  return (level: number, at: number, seconds: number) => {
    g.fillStyle = dark
    g.fillRect(0, 0, W, H)
    g.fillStyle = light
    g.globalAlpha = 0.85
    g.beginPath()
    for (let row = -1; row * cell * 0.5 < H + cell; row++) {
      for (let col = -1; col * cell < W + cell; col++) {
        const px = (col + (row % 2 ? 0.5 : 0)) * cell
        const py = row * cell * 0.5
        // Hidden behind the cover: no need to print it.
        if (px > x + 20 && px < x + SIDE - 20 && py > y + 20 && py < y + SIDE - 20) continue
        const away = Math.abs(px - W / 2) / (W / 2)
        const wave = 0.5 + 0.5 * Math.sin(py / 170 + px / 420 + (seconds * Math.PI * 2) / 14)
        const r = cell * (0.05 + away * (0.07 + 0.2 * level * wave))
        g.moveTo(px + r, py)
        g.arc(px, py, r, 0, Math.PI * 2)
      }
    }
    g.fill()
    g.globalAlpha = 1
    g.fillStyle = light
    g.fillRect(x + 16, y + 16, SIDE, SIDE)
    g.drawImage(cover, x, y, SIDE, SIDE)
    // How far the song is, as a line along the bottom.
    g.fillStyle = paper
    g.fillRect(0, H - 10, W * at, 10)
  }
}

export async function makeCoverVideo(audio: StoredAudio, cover: SavedCover, motion: Motion, { signal, onProgress = () => {} }: Control = {}): Promise<Uint8Array<ArrayBuffer>> {
  // Only fetched by those who make a video.
  const { AudioBufferSource, BufferTarget, CanvasSource, Output, WebMOutputFormat, canEncodeAudio, canEncodeVideo } = await import('mediabunny')
  const able = await Promise.all([canEncodeVideo('vp9', { width: W, height: H }), canEncodeAudio('opus', { numberOfChannels: 2, sampleRate: RATE })]).catch(() => [false])
  if (!able.every(Boolean)) throw new Error('This browser can’t make videos. Use the desktop app, or open Riff in Chrome or Edge.')

  const stereo = audio.channels.length === 1 ? [audio.channels[0], audio.channels[0]] : audio.channels
  const channels = audio.sampleRate === RATE ? stereo : await audioJob('resample', { channels: stereo, from: audio.sampleRate, to: RATE }, false, { signal })
  const samples = channels[0].length
  const seconds = samples / RATE
  const fps = FPS[motion]
  const frames = Math.max(1, Math.ceil(seconds * fps))

  const canvas = new OffscreenCanvas(W, H)
  const g = canvas.getContext('2d', { alpha: false })!
  const bitmap = await createImageBitmap(cover.file, { resizeWidth: SIDE, resizeHeight: SIDE, resizeQuality: 'high' })
  const paint = painter(g, bitmap, normalizeDesign(cover.design).palette)
  const levels = motion === 'moving' ? pulse(audio, fps, frames) : null

  const output = new Output({ format: new WebMOutputFormat(), target: new BufferTarget() })
  const picture = new CanvasSource(canvas, { codec: 'vp9', bitrate: motion === 'moving' ? 4e6 : 1.5e6, latencyMode: 'realtime', keyFrameInterval: 4 })
  const sound = new AudioBufferSource({ codec: 'opus', bitrate: 320e3 })
  output.addVideoTrack(picture, { frameRate: fps })
  output.addAudioTrack(sound)
  try {
    await output.start()
    let heard = 0
    for (let i = 0; i < frames; i++) {
      signal?.throwIfAborted()
      const at = i / fps
      // Sound goes in a little ahead of the picture, a second at a time.
      while (heard < samples && heard / RATE <= at + 1) {
        const length = Math.min(RATE, samples - heard)
        const piece = new AudioBuffer({ numberOfChannels: 2, length, sampleRate: RATE })
        channels.slice(0, 2).forEach((c, k) => piece.copyToChannel(c.subarray(heard, heard + length) as Float32Array<ArrayBuffer>, k))
        await sound.add(piece)
        heard += length
      }
      paint(levels ? levels[i] : 0.55, (i + 1) / frames, levels ? at : 0)
      await picture.add(at, Math.min(1 / fps, seconds - at))
      if (i % 12 === 0) {
        onProgress(i / frames)
        // Let the window breathe, or Cancel couldn't be pressed.
        await new Promise((r) => setTimeout(r))
      }
    }
    await output.finalize()
    onProgress(1)
    return new Uint8Array((output.target as InstanceType<typeof BufferTarget>).buffer!)
  } catch (err) {
    if (output.state !== 'finalized') await output.cancel().catch(() => {})
    throw err
  } finally {
    bitmap.close()
  }
}
