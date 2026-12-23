import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { basename, join, sep } from 'node:path'
import { app, dialog, ipcMain } from 'electron'
import { isPhotoName, isRawName } from '@shared/formats'
import type { LibraryState, Photo, PhotoRecord, Preset } from '@shared/types'

/**
 * The catalog is one JSON file in the app's data folder. It holds ratings and
 * edit recipes keyed by file path. Nothing is ever written next to, or into,
 * the original photos.
 */
interface Catalog {
  version: 1
  folders: string[]
  /** Photos added one by one. Missing in catalogs saved before this existed. */
  files?: string[]
  records: Record<string, PhotoRecord>
  presets: Preset[]
}

const catalogPath = (): string => join(app.getPath('userData'), 'catalog.json')
const thumbDir = (): string => join(app.getPath('userData'), 'thumbs')
const idOf = (path: string): string => createHash('sha1').update(path).digest('hex')

let catalog: Catalog = { version: 1, folders: [], records: {}, presets: [] }
/** Photos found by the last scan. The window can only read files listed here. */
const known = new Map<string, Photo>()

async function loadCatalog(): Promise<void> {
  let text: string
  try {
    text = await readFile(catalogPath(), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  try {
    catalog = JSON.parse(text) as Catalog
  } catch {
    // Keep the damaged file so edits in it can still be rescued by hand.
    await rename(catalogPath(), `${catalogPath()}.damaged-${Date.now()}`)
  }
}

let saving: Promise<void> = Promise.resolve()
/** Saves one at a time, through a temporary file, so a crash can't truncate it. */
function saveCatalog(): Promise<void> {
  saving = saving
    .catch(() => {})
    .then(async () => {
      const temporary = `${catalogPath()}.tmp`
      await writeFile(temporary, JSON.stringify(catalog))
      await rename(temporary, catalogPath())
    })
  return saving
}

async function describe(path: string): Promise<Photo | null> {
  const info = await stat(path).catch(() => null)
  if (!info?.isFile()) return null
  const record = catalog.records[path] ?? { rating: 0, flag: null }
  return { ...record, id: idOf(path), path, name: basename(path), isRaw: isRawName(path), modified: info.mtimeMs }
}

async function scanFolder(folder: string): Promise<Photo[]> {
  // An unplugged drive or deleted folder shows as empty instead of failing.
  const entries = await readdir(folder, { withFileTypes: true, recursive: true }).catch(() => [])
  const photos = await Promise.all(
    entries
      .filter((entry) => entry.isFile() && !entry.name.startsWith('.') && isPhotoName(entry.name))
      .map((entry) => describe(join(entry.parentPath, entry.name)))
  )
  return photos.filter((photo) => photo !== null)
}

async function scan(): Promise<LibraryState> {
  known.clear()
  for (const folder of catalog.folders) {
    for (const photo of await scanFolder(folder)) known.set(photo.id, photo)
  }
  for (const path of catalog.files ?? []) {
    const photo = await describe(path)
    if (photo) known.set(photo.id, photo)
  }
  const photos = [...known.values()].sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }))
  return { folders: catalog.folders, files: catalog.files ?? [], photos, presets: catalog.presets }
}

function find(id: string): Photo {
  const photo = known.get(id)
  if (!photo) throw new Error('That photo is no longer in the library.')
  return photo
}

export function registerLibraryIpc(): void {
  ipcMain.handle('library:load', async () => {
    await mkdir(thumbDir(), { recursive: true })
    await loadCatalog()
    return scan()
  })
  ipcMain.handle('library:addFolder', async () => {
    const result = await dialog.showOpenDialog({ title: 'Add a photo folder', properties: ['openDirectory'] })
    const folder = result.filePaths[0]
    if (result.canceled || !folder) return null
    if (!catalog.folders.includes(folder)) {
      catalog.folders.push(folder)
      await saveCatalog()
    }
    return scan()
  })
  ipcMain.handle('library:addDropped', async (_event, paths: string[]) => {
    const dropped = new Set<string>()
    for (const path of paths) {
      const info = await stat(path).catch(() => null)
      if (info?.isDirectory()) {
        if (!catalog.folders.includes(path)) catalog.folders.push(path)
        for (const photo of await scanFolder(path)) dropped.add(photo.id)
      } else if (info?.isFile() && isPhotoName(path)) {
        dropped.add(idOf(path))
        // A photo inside a folder that is already here would be listed twice.
        const covered = catalog.folders.some((folder) => path.startsWith(folder + sep))
        catalog.files ??= []
        if (!covered && !catalog.files.includes(path)) catalog.files.push(path)
      }
    }
    await saveCatalog()
    const library = await scan()
    return { library, added: library.photos.map((photo) => photo.id).filter((id) => dropped.has(id)) }
  })
  ipcMain.handle('library:clearFiles', async () => {
    catalog.files = []
    await saveCatalog()
    return scan()
  })
  ipcMain.handle('library:removeFolder', async (_event, folder: string) => {
    catalog.folders = catalog.folders.filter((existing) => existing !== folder)
    await saveCatalog()
    return scan()
  })
  ipcMain.handle('library:saveRecord', async (_event, id: string, record: PhotoRecord) => {
    const photo = find(id)
    const { rating, flag, settings } = record
    catalog.records[photo.path] = settings ? { rating, flag, settings } : { rating, flag }
    await saveCatalog()
  })
  ipcMain.handle('library:savePresets', async (_event, presets: Preset[]) => {
    catalog.presets = presets
    await saveCatalog()
  })
  ipcMain.handle('library:readPhoto', (_event, id: string) => readFile(find(id).path))
  ipcMain.handle('library:readThumb', async (_event, id: string) => {
    const photo = find(id)
    const path = join(thumbDir(), `${photo.id}.jpg`)
    const info = await stat(path).catch(() => null)
    // A thumbnail older than its photo is out of date.
    return info && info.mtimeMs >= photo.modified ? readFile(path) : null
  })
  ipcMain.handle('library:writeThumb', (_event, id: string, jpeg: Uint8Array) =>
    writeFile(join(thumbDir(), `${find(id).id}.jpg`), jpeg)
  )
}
