import { contextBridge, ipcRenderer } from 'electron'
import type { AiProgress, RiffApi } from '../shared/ipc'

const api: RiffApi = {
  ai: (job, req) => ipcRenderer.invoke('ai', job, req),
  cancelAi: (job) => ipcRenderer.invoke('cancel-ai', job),
  onAiProgress: (cb) => {
    const listener = (_e: unknown, p: AiProgress) => cb(p)
    ipcRenderer.on('ai-progress', listener)
    return () => ipcRenderer.removeListener('ai-progress', listener)
  },
  getSettings: () => ipcRenderer.invoke('get-settings'),
  updateSettings: (patch) => ipcRenderer.invoke('update-settings', patch),
  saveFile: (bytes, name, kind) => ipcRenderer.invoke('save-file', bytes, name, kind),
  openFile: (kind) => ipcRenderer.invoke('open-file', kind),
  desktop: {
    call: (name, ...args) => ipcRenderer.invoke(`desktop:${String(name)}`, ...args),
    on: (name, cb) => {
      const listener = (_e: Electron.IpcRendererEvent, payload: Parameters<typeof cb>[0]) => cb(payload)
      ipcRenderer.on(`desktop:${String(name)}`, listener)
      return () => ipcRenderer.removeListener(`desktop:${String(name)}`, listener)
    }
  }
}

contextBridge.exposeInMainWorld('riff', api)
