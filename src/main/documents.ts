import { readFile, writeFile } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { dialog, ipcMain } from 'electron'
import type { OpenedFile } from '@shared/types'
import { fileSentTo } from './window'

async function read(path: string): Promise<OpenedFile> {
  return { name: basename(path), bytes: new Uint8Array(await readFile(path)) }
}

/** File access for the Photoshop side: only files the person picks, or was sent. */
export function registerDocumentIpc(): void {
  ipcMain.handle('document:initial', (event) => {
    const file = fileSentTo(event.sender.id)
    return file ? read(file) : null
  })
  ipcMain.handle('document:open', async (_event, extensions: string[]) => {
    const result = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [{ name: 'Supported files', extensions }]
    })
    return result.canceled || !result.filePaths[0] ? null : read(result.filePaths[0])
  })
  ipcMain.handle('document:save', async (_event, suggestedName: string, bytes: Uint8Array) => {
    const extension = extname(suggestedName).slice(1)
    const result = await dialog.showSaveDialog({
      defaultPath: suggestedName,
      filters: extension ? [{ name: extension.toUpperCase(), extensions: [extension] }] : []
    })
    if (result.canceled || !result.filePath) return null
    await writeFile(result.filePath, bytes)
    return result.filePath
  })
}
