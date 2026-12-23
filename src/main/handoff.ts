import { spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { app, ipcMain } from 'electron'

/** Sends a photo to the Photoshop side by saving a PNG and starting that program with it. */
export function registerHandoffIpc(root: string): void {
  ipcMain.handle('editInLayers', async (_event, name: string, png: Uint8Array) => {
    const folder = join(app.getPath('temp'), 'PhotoEditingSoftware', String(Date.now()))
    await mkdir(folder, { recursive: true })
    const file = join(folder, basename(name))
    await writeFile(file, png)
    const sandbox = process.argv.includes('--no-sandbox') ? ['--no-sandbox'] : []
    const program = join(root, 'photoshop.js')
    spawn(process.execPath, [...sandbox, program, `--open=${file}`], { detached: true, stdio: 'ignore' }).unref()
  })
}
