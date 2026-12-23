import { writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { dialog, ipcMain, shell } from 'electron'

let folder: string | null = null

async function writeWithoutOverwriting(dir: string, name: string, bytes: Uint8Array): Promise<string> {
  const safe = basename(name)
  const ext = extname(safe)
  const stem = safe.slice(0, safe.length - ext.length)
  for (let n = 1; ; n++) {
    const path = join(dir, n === 1 ? safe : `${stem} (${n})${ext}`)
    try {
      // "wx" fails if the file already exists, so a photo is never replaced.
      await writeFile(path, bytes, { flag: 'wx' })
      return path
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
}

export function registerExportIpc(): void {
  ipcMain.handle('export:chooseFolder', async () => {
    const result = await dialog.showOpenDialog({
      title: 'Export to folder',
      properties: ['openDirectory', 'createDirectory']
    })
    if (result.canceled || !result.filePaths[0]) return null
    folder = result.filePaths[0]
    return folder
  })
  ipcMain.handle('export:writeFile', (_event, name: string, bytes: Uint8Array) => {
    if (!folder) throw new Error('Choose an export folder first.')
    return writeWithoutOverwriting(folder, name, bytes)
  })
  ipcMain.handle('export:reveal', async () => {
    if (folder) await shell.openPath(folder)
  })
}
