import { contextBridge, ipcRenderer } from 'electron'
import type { PhotoshopApi } from '@shared/types'

const api: PhotoshopApi = {
  initialFile: () => ipcRenderer.invoke('document:initial'),
  openFile: (extensions) => ipcRenderer.invoke('document:open', extensions),
  saveFile: (suggestedName, bytes) => ipcRenderer.invoke('document:save', suggestedName, bytes)
}

contextBridge.exposeInMainWorld('api', api)
