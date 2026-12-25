// The speech model behind the guide voices: Kokoro, 82 million numbers, by
// hexgrad, under the Apache 2.0 licence. It is fetched once, from a fixed
// version, and checked before it is used.

import { carve, type Value } from '../onnxCarve'

const VERSION = 'dd4401a9add81ac692d20e240d22ec9dda82cc29'
const HOME = `https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX-timestamped/resolve/${VERSION}/`

export interface ModelFile {
  name: string
  url: string
  size: number
  sha256: string
}

const file = (name: string, path: string, size: number, sha256: string): ModelFile => ({ name, url: HOME + path, size, sha256 })

export const MODEL = file('kokoro', 'onnx/model_quantized.onnx', 92361055, 'c0c02b3299fd97c34ea92a98e6d41eaa1a739c8f77bf685aac34bd7b34c1132c')
export const HEART = file('af_heart', 'voices/af_heart.bin', 522240, 'd583ccff3cdca2f7fae535cb998ac07e9fcb90f09737b9a41fa2734ec44a8f0b')
export const MICHAEL = file('am_michael', 'voices/am_michael.bin', 522240, '1d1f21dd8da39c30705cd4c75d039d265e9bc4a2a93ed09bc9e1b1225eb95ba1')
export const FILES = [MODEL, HEART, MICHAEL]
export const DOWNLOAD_SIZE = FILES.reduce((n, f) => n + f.size, 0)

const value = (name: string, type: Value['type'] = 'float32', ...shape: (number | null)[]): Value => ({ name, type, shape: [1, ...shape] })

/** The model's own names for the places where Riff steps in. */
export const NAMES = { ids: 'input_ids', style: 'style', speed: 'speed', steps: '/encoder/Clip_output_0', natural: 'durations', f0: '/encoder/Reshape_output_0', energy: '/encoder/Reshape_1_output_0', sound: 'waveform' }

const [ids, style, speed, steps] = [value(NAMES.ids, 'int64', null), value(NAMES.style, 'float32', 256), { ...value(NAMES.speed), shape: [1] }, value(NAMES.steps, 'float32', null)]
const [natural, f0, energy, sound] = [NAMES.natural, NAMES.f0, NAMES.energy, NAMES.sound].map((n) => value(n, 'float32', null))

/** The half that plans lengths, pitch and loudness, and the half that speaks a plan. */
export const planner = (model: Uint8Array) => carve(model, [ids, style, speed, steps], [natural, f0, energy])
export const speaker = (model: Uint8Array) => carve(model, [ids, style, steps, f0, energy], [sound])

/** The row of a voice file that describes the speaker for a phrase of so many tokens. */
export const styleFor = (voice: Float32Array, tokens: number) => {
  const row = Math.min(voice.length / 256 - 1, Math.max(0, tokens - 2))
  return voice.slice(row * 256, (row + 1) * 256)
}
