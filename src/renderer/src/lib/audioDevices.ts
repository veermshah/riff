import * as Tone from 'tone'
import { clamp, num } from '@shared/song'
import { store } from './api'
import { nativeOf } from './worklets'

// Which microphone and speakers to use, and how. Remembered per device, since
// a USB interface and a laptop mic want different settings.

export interface AudioPrefs {
  /** Device ids; '' is the system default. */
  input: string
  output: string
  /** Input of the interface to record; -1 mixes them. */
  channel: number
  /** With speakers the mic would record the music, so the browser has to remove it, which costs voice quality. */
  listening: 'headphones' | 'speakers'
  /** 0 follows the device. */
  sampleRate: number
  buffer: 'interactive' | 'balanced' | 'playback'
  countIn: number
  /** Keep clicking while recording. */
  click: boolean
  /** 0..1 */
  clickVolume: number
  musicVolume: number
  /** Hear yourself through Riff while recording. */
  monitor: boolean
  /** Tune what you hear of yourself. The recording stays clean. */
  tuneMonitor: boolean
  voiceVolume: number
  /** Measured round trip in seconds, by device pair and settings. */
  latency: Record<string, number>
}

export const DEFAULT_PREFS: AudioPrefs = {
  input: '', output: '', channel: 0, listening: 'headphones', sampleRate: 0, buffer: 'interactive',
  countIn: 1, click: false, clickVolume: 0.5, musicVolume: 0.8, monitor: false, tuneMonitor: false, voiceVolume: 0.8, latency: {}
}

const KEY = 'riff.audio.v1'

export function loadPrefs(): AudioPrefs {
  let raw: Partial<AudioPrefs> = {}
  try {
    raw = JSON.parse(store.get(KEY) ?? '{}')
  } catch {
    /* start fresh */
  }
  const d = DEFAULT_PREFS
  const share = (v: unknown, fallback: number) => clamp(num(v, fallback), 0, 1)
  return {
    input: typeof raw.input === 'string' ? raw.input : '',
    output: typeof raw.output === 'string' ? raw.output : '',
    channel: Math.round(clamp(num(raw.channel, 0), -1, 31)),
    listening: raw.listening === 'speakers' ? 'speakers' : 'headphones',
    sampleRate: [44100, 48000, 88200, 96000].includes(raw.sampleRate as number) ? raw.sampleRate! : 0,
    buffer: raw.buffer === 'balanced' || raw.buffer === 'playback' ? raw.buffer : 'interactive',
    countIn: Math.round(clamp(num(raw.countIn, d.countIn), 0, 4)),
    click: raw.click === true,
    clickVolume: share(raw.clickVolume, d.clickVolume),
    musicVolume: share(raw.musicVolume, d.musicVolume),
    monitor: raw.monitor === true,
    tuneMonitor: raw.tuneMonitor === true,
    voiceVolume: share(raw.voiceVolume, d.voiceVolume),
    latency: Object.fromEntries(Object.entries(raw.latency ?? {}).filter(([, v]) => typeof v === 'number' && v >= 0 && v < 2))
  }
}

export const savePrefs = (p: AudioPrefs) => store.set(KEY, JSON.stringify(p))

/** A measurement only holds for the same devices with the same settings. */
export const latencyKey = (p: AudioPrefs) => [p.input || 'default', p.output || 'default', p.sampleRate, p.buffer, p.listening].join('|')

/** What the audio engine has to be rebuilt for. */
export const contextKey = (p: AudioPrefs) => `${p.sampleRate}|${p.buffer}`

type Native = AudioContext & { setSinkId?: (id: string) => Promise<void> }

export const nativeContext = () => nativeOf(Tone.getContext()) as Native

let current = ''

/** Make Tone's context match the settings. The engine is built on it straight after. */
export function openContext(p: AudioPrefs) {
  const key = contextKey(p)
  if (key === current) return
  const first = current === ''
  current = key
  if (first && key === contextKey(DEFAULT_PREFS)) return
  const old = Tone.getContext()
  Tone.setContext(new Tone.Context({ latencyHint: p.buffer, ...(p.sampleRate ? { sampleRate: p.sampleRate } : {}) }))
  // Nodes of the old engine are taken down by its owner first.
  setTimeout(() => { void (old as Tone.Context).close?.().catch(() => {}) }, 500)
}

export const canPickOutput = () => typeof nativeContext().setSinkId === 'function'

export async function setOutput(id: string) {
  const ctx = nativeContext()
  if (!ctx.setSinkId) return
  await ctx.setSinkId(id)
}

export interface Devices {
  inputs: { id: string; name: string }[]
  outputs: { id: string; name: string }[]
  /** Names are hidden until the microphone has been allowed once. */
  named: boolean
}

export async function listDevices(): Promise<Devices> {
  const all = (await navigator.mediaDevices?.enumerateDevices().catch(() => [])) ?? []
  const pick = (kind: MediaDeviceKind) =>
    all.filter((d) => d.kind === kind && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications').map((d) => ({ id: d.deviceId, name: d.label || 'Unnamed device' }))
  return { inputs: pick('audioinput'), outputs: pick('audiooutput'), named: all.some((d) => d.kind === 'audioinput' && !!d.label) }
}

/** What the browser says the delay from "scheduled" to "recorded back" is. Often optimistic, so measuring beats it. */
export function reportedLatency(stream: MediaStream | null): number {
  const ctx = nativeContext()
  const out = [ctx.outputLatency, ctx.baseLatency].find((v) => Number.isFinite(v) && v > 0) ?? 0
  const input = (stream?.getAudioTracks()[0]?.getSettings() as { latency?: number } | undefined)?.latency
  return out + (input && Number.isFinite(input) && input < 1 ? input : 0)
}
