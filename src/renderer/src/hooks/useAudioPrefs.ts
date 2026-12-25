import { useCallback, useEffect, useState } from 'react'
import { listDevices, loadPrefs, savePrefs, setOutput, type AudioPrefs, type Devices } from '../lib/audioDevices'

/** Audio settings and the devices that are plugged in right now. */
export function useAudioPrefs() {
  const [prefs, setPrefs] = useState(loadPrefs)
  const [devices, setDevices] = useState<Devices>({ inputs: [], outputs: [], named: false })

  const change = useCallback((patch: Partial<AudioPrefs>) => setPrefs((p) => {
    const next = { ...p, ...patch }
    savePrefs(next)
    return next
  }), [])

  const refresh = useCallback(() => void listDevices().then(setDevices), [])
  useEffect(() => {
    refresh()
    navigator.mediaDevices?.addEventListener('devicechange', refresh)
    return () => navigator.mediaDevices?.removeEventListener('devicechange', refresh)
  }, [refresh])

  return { prefs, change, devices, refresh }
}

export type AudioSettings = ReturnType<typeof useAudioPrefs>

/** Send sound to the chosen output, or the default if it has been unplugged. Runs again when the engine is rebuilt. */
export function useOutput(prefs: AudioPrefs, devices: Devices, engine: unknown) {
  const there = !prefs.output || devices.outputs.some((d) => d.id === prefs.output)
  useEffect(() => {
    if (engine) void setOutput(there ? prefs.output : '').catch(() => setOutput('').catch(() => {}))
  }, [prefs.output, there, engine])
}
