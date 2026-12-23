import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, sep } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { isPhotoName, isRawName } from '@shared/formats'
import type { Album, History, LibraryState, Photo, PhotoRecord, Preset } from '@shared/types'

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
  albums?: Album[]
  /** Numbers of the extra versions of a photo, by file path. */
  versions?: Record<string, number[]>
}

const catalogPath = (): string => join(app.getPath('userData'), 'catalog.json')
const historyDir = (): string => join(app.getPath('userData'), 'history')
const areaDir = (): string => join(app.getPath('userData'), 'areas')
const thumbDir = (): string => join(app.getPath('userData'), 'thumbs')
/** What a photo is filed under: its path, plus a number for extra versions. Paths can't contain "|" on Windows. */
const keyOf = (path: string, version?: number): string => (version ? `${path}|${version}` : path)
const idOf = (key: string): string => createHash('sha1').update(key).digest('hex')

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
let waiting: Promise<void> | null = null
/**
 * Saves one at a time, through a temporary file, so a crash can't truncate it.
 * Changing 500 photos at once asks 500 times; those that wait share one save.
 */
function saveCatalog(): Promise<void> {
  if (waiting) return waiting
  waiting = saving = saving
    .catch(() => {})
    .then(async () => {
      waiting = null
      const temporary = `${catalogPath()}.tmp`
      await writeFile(temporary, JSON.stringify(catalog))
      await rename(temporary, catalogPath())
    })
  return saving
}

/** Everything known about a file: the photo itself, then any extra versions. */
async function describe(path: string): Promise<Photo[]> {
  const info = await stat(path).catch(() => null)
  if (!info?.isFile()) return []
  return [undefined, ...(catalog.versions?.[path] ?? [])].map((version) => {
    const key = keyOf(path, version)
    const record = catalog.records[key] ?? { rating: 0, flag: null }
    const photo: Photo = { ...record, id: idOf(key), path, name: basename(path), isRaw: isRawName(path), modified: info.mtimeMs }
    return version ? { ...photo, version } : photo
  })
}

async function scanFolder(folder: string): Promise<Photo[]> {
  // An unplugged drive or deleted folder shows as empty instead of failing.
  const entries = await readdir(folder, { withFileTypes: true, recursive: true }).catch(() => [])
  const photos = await Promise.all(
    entries
      .filter((entry) => entry.isFile() && !entry.name.startsWith('.') && isPhotoName(entry.name))
      .map((entry) => describe(join(entry.parentPath, entry.name)))
  )
  return photos.flat()
}

async function scan(): Promise<LibraryState> {
  known.clear()
  for (const folder of catalog.folders) {
    for (const photo of await scanFolder(folder)) known.set(photo.id, photo)
  }
  for (const path of catalog.files ?? []) {
    for (const photo of await describe(path)) known.set(photo.id, photo)
  }
  const photos = [...known.values()].sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }) || (a.version ?? 1) - (b.version ?? 1))
  return { folders: catalog.folders, files: catalog.files ?? [], photos, presets: catalog.presets, albums: catalog.albums ?? [] }
}

/** Areas get their ids from the window, so make sure one can't point outside the folder. */
function areaPath(id: string): string {
  if (!/^[\w-]+$/.test(id)) throw new Error('That is not an area.')
  return join(areaDir(), `${id}.png`)
}

function find(id: string): Photo {
  const photo = known.get(id)
  if (!photo) throw new Error('That photo is no longer in the library.')
  return photo
}

export function registerLibraryIpc(): void {
  ipcMain.handle('library:load', async () => {
    await mkdir(thumbDir(), { recursive: true })
    await mkdir(historyDir(), { recursive: true })
    await mkdir(areaDir(), { recursive: true })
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
  ipcMain.handle('library:saveMerged', async (event, from: string, name: string, bytes: Uint8Array) => {
    const window = BrowserWindow.fromWebContents(event.sender)!
    const result = await dialog.showSaveDialog(window, {
      title: 'Save the merged photo',
      defaultPath: join(dirname(find(from).path), basename(name)),
      filters: [{ name: 'TIFF', extensions: ['tif'] }]
    })
    if (result.canceled || !result.filePath) return null
    const path = /\.tiff?$/i.test(result.filePath) ? result.filePath : `${result.filePath}.tif`
    // Photos already in the library are never written over, even by request.
    const same = (other: string): boolean => (process.platform === 'win32' ? other.toLowerCase() === path.toLowerCase() : other === path)
    if ([...known.values()].some((photo) => same(photo.path))) throw new Error('That photo is already in your library. Choose another name.')
    const temporary = `${path}.part`
    await writeFile(temporary, bytes)
    await rename(temporary, path)
    if (!catalog.folders.some((folder) => path.startsWith(folder + sep))) (catalog.files ??= []).push(path)
    await saveCatalog()
    return { library: await scan(), id: idOf(path) }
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
    const { rating, flag, keywords, settings } = record
    catalog.records[keyOf(photo.path, photo.version)] = { rating, flag, ...(keywords?.length ? { keywords } : {}), ...(settings ? { settings } : {}) }
    await saveCatalog()
  })
  ipcMain.handle('library:savePresets', async (_event, presets: Preset[]) => {
    catalog.presets = presets
    await saveCatalog()
  })
  ipcMain.handle('library:saveAlbums', async (_event, albums: Album[]) => {
    catalog.albums = albums
    await saveCatalog()
  })
  ipcMain.handle('library:addVersion', async (_event, id: string) => {
    const { path, version } = find(id)
    catalog.versions ??= {}
    const numbers = (catalog.versions[path] ??= [])
    const next = Math.max(1, ...numbers) + 1
    numbers.push(next)
    const record = catalog.records[keyOf(path, version)]
    if (record) catalog.records[keyOf(path, next)] = structuredClone(record)
    await saveCatalog()
    const made = (await describe(path)).find((photo) => photo.version === next)
    if (!made) throw new Error('That photo can’t be read any more.')
    known.set(made.id, made)
    return made
  })
  ipcMain.handle('library:removeVersion', async (_event, id: string) => {
    const { path, version } = find(id)
    const numbers = catalog.versions?.[path]
    if (!version || !numbers) throw new Error('Only extra versions can be deleted.')
    catalog.versions![path] = numbers.filter((number) => number !== version)
    delete catalog.records[keyOf(path, version)]
    known.delete(id)
    await saveCatalog()
    // A new version may get the same number later, and should start clean.
    await rm(join(historyDir(), `${id}.json`), { force: true })
    await rm(join(thumbDir(), `${id}.jpg`), { force: true })
  })
  ipcMain.handle('library:readPhoto', (_event, id: string) => readFile(find(id).path))
  ipcMain.handle('library:readHistory', async (_event, id: string) => {
    const text = await readFile(join(historyDir(), `${find(id).id}.json`), 'utf8').catch(() => null)
    try {
      return text ? (JSON.parse(text) as History) : null
    } catch {
      return null // history is a convenience; the edits themselves are in the catalog
    }
  })
  ipcMain.handle('library:writeHistory', (_event, id: string, history: History) =>
    writeFile(join(historyDir(), `${find(id).id}.json`), JSON.stringify(history))
  )
  ipcMain.handle('library:readArea', (_event, id: string) => readFile(areaPath(id)).catch(() => null))
  ipcMain.handle('library:writeArea', (_event, id: string, png: Uint8Array) => writeFile(areaPath(id), png))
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
