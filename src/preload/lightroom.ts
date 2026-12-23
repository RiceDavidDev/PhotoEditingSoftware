import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { AppApi } from '@shared/types'

/**
 * The window has no direct access to files. These functions are the only way
 * it can ask the main process to touch the disk.
 */
const api: AppApi = {
  library: {
    load: () => ipcRenderer.invoke('library:load'),
    addFolder: () => ipcRenderer.invoke('library:addFolder'),
    // Only this side of the bridge may learn where a dropped file is on the disk.
    addDropped: (files) => ipcRenderer.invoke('library:addDropped', files.map((file) => webUtils.getPathForFile(file)).filter(Boolean)),
    saveMerged: (from, name, bytes) => ipcRenderer.invoke('library:saveMerged', from, name, bytes),
    clearFiles: () => ipcRenderer.invoke('library:clearFiles'),
    removeFolder: (folder) => ipcRenderer.invoke('library:removeFolder', folder),
    saveRecord: (id, record) => ipcRenderer.invoke('library:saveRecord', id, record),
    savePresets: (presets) => ipcRenderer.invoke('library:savePresets', presets),
    saveAlbums: (albums) => ipcRenderer.invoke('library:saveAlbums', albums),
    addVersion: (id) => ipcRenderer.invoke('library:addVersion', id),
    removeVersion: (id) => ipcRenderer.invoke('library:removeVersion', id),
    readPhoto: (id) => ipcRenderer.invoke('library:readPhoto', id),
    readHistory: (id) => ipcRenderer.invoke('library:readHistory', id),
    writeHistory: (id, history) => ipcRenderer.invoke('library:writeHistory', id, history),
    readArea: (id) => ipcRenderer.invoke('library:readArea', id),
    writeArea: (id, png) => ipcRenderer.invoke('library:writeArea', id, png),
    readThumb: (id) => ipcRenderer.invoke('library:readThumb', id),
    writeThumb: (id, jpeg) => ipcRenderer.invoke('library:writeThumb', id, jpeg)
  },
  editInLayers: (name, png) => ipcRenderer.invoke('editInLayers', name, png),
  export: {
    chooseFolder: () => ipcRenderer.invoke('export:chooseFolder'),
    writeFile: (name, bytes) => ipcRenderer.invoke('export:writeFile', name, bytes),
    reveal: () => ipcRenderer.invoke('export:reveal')
  }
}

contextBridge.exposeInMainWorld('api', api)
