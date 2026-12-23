import { create } from 'zustand'
import { fullSettings, lookOnly, sameSettings } from '@shared/settings'
import type { Album, DevelopSettings, Flag, History, LibraryState, Photo, Preset, Step } from '@shared/types'
import { addStep, describeChange, repeatChange, resume } from './history'
import { forgetThumb, redrawLater } from './library/thumbs'

export interface Filter {
  /** A folder's path, ONE_BY_ONE, or null for everything. */
  folder: string | null
  /** An album's id. Used instead of a folder. */
  album: string | null
  search: string
  minRating: number
  flag: 'all' | 'pick' | 'reject' | 'unflagged'
}

export const NO_FILTER: Filter = { folder: null, album: null, search: '', minRating: 0, flag: 'all' }

/** Stands in for a folder path when showing photos that were added one by one. */
export const ONE_BY_ONE = ':files'

interface Store {
  ready: boolean
  view: 'library' | 'develop'
  folders: string[]
  files: string[]
  photos: Photo[]
  presets: Preset[]
  albums: Album[]
  filter: Filter
  selected: string[]
  activeId: string | null
  /** Every edit to the photo that is open. Undo and redo move through it. */
  history: History
  /** Whether edits in Develop reach every selected photo. */
  together: boolean
  /** Settings as they were when the current drag began. */
  gesture: DevelopSettings | null
  copied: Partial<DevelopSettings> | null
  exporting: boolean
  /** The merge window, when it is open. */
  merging: 'hdr' | 'panorama' | null
  message: string | null
}

export const useStore = create<Store>(() => ({
  ready: false,
  view: 'library',
  folders: [],
  files: [],
  photos: [],
  presets: [],
  albums: [],
  filter: NO_FILTER,
  selected: [],
  activeId: null,
  history: { steps: [], position: -1 },
  together: false,
  gesture: null,
  copied: null,
  exporting: false,
  merging: null,
  message: null
}))

const { getState: get, setState: set } = useStore

let clearMessage: ReturnType<typeof setTimeout>
export function say(message: string): void {
  set({ message })
  clearTimeout(clearMessage)
  clearMessage = setTimeout(() => set({ message: null }), 6000)
}
/** What went wrong, without the wrapping that Electron adds. */
export const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(error)
export const complain = (error: unknown): void => say(reasonOf(error))

export const settingsOf = (photo: Photo): DevelopSettings => fullSettings(photo.settings)
export const activePhoto = (state: Store): Photo | undefined => state.photos.find((photo) => photo.id === state.activeId)

/** Whether every word is somewhere in the photo's path or keywords. */
function matches(photo: Photo, words: string[]): boolean {
  if (words.length === 0) return true
  const text = `${photo.path} ${photo.keywords?.join(' ') ?? ''}`.toLowerCase()
  return words.every((word) => text.includes(word))
}

/** The photos that pass the current filter, in library order. */
export function visiblePhotos(photos: Photo[], filter: Filter): Photo[] {
  const files = filter.folder === ONE_BY_ONE ? new Set(get().files) : null
  const album = filter.album ? new Set(get().albums.find(({ id }) => id === filter.album)?.photos) : null
  const words = filter.search.toLowerCase().split(/\s+/).filter(Boolean)
  return photos.filter(
    (photo) =>
      (!album || album.has(photo.id)) &&
      matches(photo, words) &&
      (files ? files.has(photo.path) : !filter.folder || photo.path.startsWith(filter.folder + (filter.folder.includes('\\') ? '\\' : '/'))) &&
      photo.rating >= filter.minRating &&
      (filter.flag === 'all' || (filter.flag === 'unflagged' ? photo.flag === null : photo.flag === filter.flag))
  )
}

function showLibrary(library: LibraryState): void {
  const ids = new Set(library.photos.map((photo) => photo.id))
  const { selected, activeId, filter } = get()
  set({
    ...library,
    ready: true,
    selected: selected.filter((id) => ids.has(id)),
    activeId: activeId && ids.has(activeId) ? activeId : null,
    filter: filter.folder && !(filter.folder === ONE_BY_ONE ? library.files.length : library.folders.includes(filter.folder)) ? { ...filter, folder: null } : filter
  })
}

export const loadLibrary = (): Promise<void> => window.api.library.load().then(showLibrary, complain)
export async function addFolder(): Promise<void> {
  const library = await window.api.library.addFolder()
  if (library) showLibrary(library)
}
export const removeFolder = async (folder: string): Promise<void> => showLibrary(await window.api.library.removeFolder(folder))

export const clearFiles = async (): Promise<void> => showLibrary(await window.api.library.clearFiles())

/** Brings dropped photos and folders into the library and selects them. */
export async function addDropped(files: File[]): Promise<void> {
  if (files.length === 0) return
  commit()
  const { library, added } = await window.api.library.addDropped(files)
  showLibrary(library)
  const first = added[0]
  if (!first) return say('Nothing there can be opened. Drop photos, or folders that contain photos.')
  // Clear the filter, so what was just added can't be hidden by it.
  set({ filter: NO_FILTER })
  // One photo dropped while developing is a request to develop that one.
  const stay = get().view === 'develop' && added.length === 1 && files.length === 1
  open(first, stay ? 'develop' : 'library')
  set({ selected: added })
  say(`${added.length} ${added.length === 1 ? 'photo' : 'photos'} added.`)
}

/** Saves a merged photo where the person chooses, and opens it. Returns false if they cancel. */
export async function addMerged(from: string, name: string, bytes: Uint8Array<ArrayBuffer>, look: DevelopSettings | null): Promise<boolean> {
  const result = await window.api.library.saveMerged(from, name, bytes)
  if (!result) return false
  showLibrary(result.library)
  set({ filter: NO_FILTER })
  open(result.id, 'develop')
  if (look) edit((settings) => ({ ...settings, highlights: look.highlights, shadows: look.shadows }), 'HDR starting point')
  say('The merged photo is in your library.')
  return true
}

/** Changes photos in memory and saves their records to the catalog. */
function update(ids: string[], change: (photo: Photo) => Partial<Photo>, save = true): void {
  const changing = new Set(ids)
  const photos = get().photos.map((photo) => (changing.has(photo.id) ? { ...photo, ...change(photo) } : photo))
  set({ photos })
  if (save) for (const photo of photos) if (changing.has(photo.id)) persist(photo)
}

function persist({ id, rating, flag, keywords, settings }: Photo): void {
  window.api.library.saveRecord(id, { rating, flag, keywords, settings }).catch(complain)
}

/** Ratings and flags apply to the selection in the library, and to the open photo in Develop. */
const targets = (): string[] => {
  const { view, activeId, selected, together } = get()
  return view === 'develop' && activeId && !together ? [activeId] : selected
}
export const rate = (rating: number): void => update(targets(), () => ({ rating }))
export const flag = (value: Flag): void => update(targets(), () => ({ flag: value }))

export function open(id: string, view = get().view): void {
  const { activeId, selected } = get()
  if (id !== activeId) {
    commit()
    saveHistory()
    set({ history: { steps: [], position: -1 }, gesture: null, together: false })
  }
  set({ activeId: id, selected: selected.includes(id) ? selected : [id], view })
  if (id !== activeId) loadHistory(id)
}

function loadHistory(id: string): void {
  const photo = activePhoto(get())!
  set({ history: resume(null, settingsOf(photo)) })
  window.api.library.readHistory(id).then((saved) => {
    const { activeId, history } = get()
    if (activeId !== id || !saved) return
    // Keep anything edited while the file was being read.
    const [first, ...since] = history.steps
    const joined = resume(saved, first!.settings)
    set({ history: { steps: [...joined.steps.slice(0, joined.position + (since.length ? 1 : Infinity)), ...since], position: joined.position + history.position } })
  }, complain)
}

let historyTimer: ReturnType<typeof setTimeout> | undefined
/** Brush strokes make steps large, so keep only as many as fit in a few megabytes. */
const HISTORY_SIZE = 4_000_000
/** Writes the open photo's history to disk, if it has changed since the last time. */
export function saveHistory(): void {
  if (!historyTimer) return
  clearTimeout(historyTimer)
  historyTimer = undefined
  const { activeId, history } = get()
  if (!activeId) return
  let size = 0
  let from = history.steps.length
  while (from > 0 && (size += JSON.stringify(history.steps[from - 1]!.settings).length) < HISTORY_SIZE) from--
  from = Math.min(from, history.position)
  const steps = history.steps.slice(from).map(({ others: _others, ...step }) => step)
  window.api.library.writeHistory(activeId, { steps, position: history.position - from }).catch(complain)
}
function setHistory(history: History): void {
  set({ history })
  clearTimeout(historyTimer)
  historyTimer = setTimeout(saveHistory, 1500)
}

/** Selects photos by click: Ctrl adds or takes away one, Shift takes a range. */
export function choose(id: string, keys: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }): void {
  const { photos, filter, activeId, selected, view } = get()
  const ids = visiblePhotos(photos, filter).map((photo) => photo.id)
  const from = activeId ? ids.indexOf(activeId) : -1
  if (keys.shiftKey && from >= 0) {
    const to = ids.indexOf(id)
    set({ selected: ids.slice(Math.min(from, to), Math.max(from, to) + 1) })
  } else if (keys.ctrlKey || keys.metaKey) {
    const on = selected.includes(id)
    // In Develop, the photo on screen always stays selected.
    if (view === 'develop' && id === activeId) return
    set({ selected: on ? selected.filter((other) => other !== id) : [...selected, id] })
    if (!on && view === 'library') open(id)
  } else {
    set({ selected: [id] })
    open(id)
  }
  if (get().selected.length < 2) set({ together: false })
}

/** Moves to the next or previous photo in the filtered list. */
export function step(by: number): void {
  const { photos, filter, activeId } = get()
  const list = visiblePhotos(photos, filter)
  const next = list[list.findIndex((photo) => photo.id === activeId) + by]
  if (!next) return
  set({ selected: [next.id] })
  open(next.id)
}

/** Changes the open photo on screen. Call commit when the gesture ends. */
export function adjust(change: (settings: DevelopSettings) => DevelopSettings): void {
  const photo = activePhoto(get())
  if (!photo) return
  const before = settingsOf(photo)
  if (!get().gesture) set({ gesture: before })
  update([photo.id], () => ({ settings: change(before) }), false)
}

/** Puts several photos' settings back or forward, and redraws their thumbnails. */
function setMany(settings: Record<string, DevelopSettings>): void {
  const ids = Object.keys(settings)
  if (ids.length === 0) return
  update(ids, (photo) => ({ settings: settings[photo.id]! }))
  redrawLater(ids)
}

/** Records a step for the open photo, along with any other photos it changed. */
function record(label: string, others: Step['others'] = {}): void {
  const photo = activePhoto(get())!
  const { steps, position } = get().history
  const step: Step = { label, at: Date.now(), settings: settingsOf(photo) }
  if (Object.keys(others).length > 0) step.others = others
  setHistory(addStep(steps, position, step))
  persist(photo)
  setMany(Object.fromEntries(Object.entries(others).map(([id, { after }]) => [id, after])))
}

/** Works out what a change does to the other selected photos. */
function changeOthers(ids: string[], change: (settings: DevelopSettings) => DevelopSettings): NonNullable<Step['others']> {
  const { photos, activeId } = get()
  const chosen = new Set(ids)
  return Object.fromEntries(
    photos
      .filter(({ id }) => id !== activeId && chosen.has(id))
      .map((photo) => {
        const before = settingsOf(photo)
        return [photo.id, { before, after: change(before) }]
      })
  )
}

/** Turns everything since the last commit into a single undo step, and saves it. */
export const commit = (): void => commitAs()

function commitAs(label?: string): void {
  const { gesture, together, selected } = get()
  const photo = activePhoto(get())
  if (!photo || !gesture) return
  set({ gesture: null })
  const now = settingsOf(photo)
  if (sameSettings(gesture, now)) return
  record(label ?? describeChange(gesture, now), together ? changeOthers(selected, (settings) => repeatChange(settings, gesture, now)) : {})
}

export function edit(change: (settings: DevelopSettings) => DevelopSettings, label?: string): void {
  commit()
  adjust(change)
  commitAs(label)
}

/** Goes to any step in the history, back or forward. */
export function goTo(position: number): void {
  commit()
  const { history, activeId } = get()
  const target = history.steps[position]
  if (!activeId || !target || position === history.position) return
  const settings: Record<string, DevelopSettings> = {}
  for (let i = history.position; i > position; i--) {
    for (const [id, { before }] of Object.entries(history.steps[i]!.others ?? {})) settings[id] = before
  }
  for (let i = history.position + 1; i <= position; i++) {
    for (const [id, { after }] of Object.entries(history.steps[i]!.others ?? {})) settings[id] = after
  }
  setHistory({ ...history, position })
  update([activeId], () => ({ settings: target.settings }))
  if (get().view === 'library') redrawLater([activeId])
  setMany(settings)
}
export const undo = (): void => (commit(), goTo(get().history.position - 1))
export const redo = (): void => (commit(), goTo(get().history.position + 1))

/** Applies a look to the open photo in Develop, or to the whole selection in the library. */
export function applyLook(look: Partial<DevelopSettings>, label: string): void {
  const { view, selected, activeId } = get()
  const change = (settings: DevelopSettings): DevelopSettings => ({ ...settings, ...structuredClone(look) })
  if (view === 'develop' && !get().together) return edit(change, label)
  if (selected.length === 0) return
  // Undo steps belong to one photo, so one of the selection has to be open.
  if (!activeId || !selected.includes(activeId)) open(selected[0]!)
  commit()
  adjust(change)
  set({ gesture: null })
  record(label, changeOthers(selected, change))
  if (view === 'library') redrawLater([get().activeId!])
}

/** Gives every selected photo the look of the one that is open. */
export function matchSelected(): void {
  commit()
  const photo = activePhoto(get())
  if (!photo) return
  const look = lookOnly(settingsOf(photo))
  const others = changeOthers(get().selected, (settings) => ({ ...settings, ...structuredClone(look) }))
  record('Match other photos', others)
  const count = Object.keys(others).length
  say(`${count} ${count === 1 ? 'photo matches' : 'photos match'} this one now.`)
}

export function copyLook(): void {
  const photo = activePhoto(get())
  if (!photo) return
  set({ copied: lookOnly(settingsOf(photo)) })
  say('Settings copied. Select other photos and paste to apply them.')
}
export function pasteLook(): void {
  const { copied } = get()
  if (copied) applyLook(copied, 'Paste settings')
}

function setPresets(presets: Preset[]): void {
  set({ presets })
  window.api.library.savePresets(presets).catch(complain)
}
export function savePreset(name: string): void {
  const photo = activePhoto(get())
  if (photo) setPresets([...get().presets, { id: crypto.randomUUID(), name, settings: lookOnly(settingsOf(photo)) }])
}
export const deletePreset = (id: string): void => setPresets(get().presets.filter((preset) => preset.id !== id))

function setAlbums(albums: Album[]): void {
  set({ albums })
  window.api.library.saveAlbums(albums).catch(complain)
}
/** Makes an album from the selected photos and shows it. */
export function addAlbum(name: string): void {
  const { albums, selected, filter } = get()
  const album = { id: crypto.randomUUID(), name, photos: selected }
  setAlbums([...albums, album])
  set({ filter: { ...filter, folder: null, album: album.id } })
}
export function deleteAlbum(id: string): void {
  const { albums, filter } = get()
  setAlbums(albums.filter((album) => album.id !== id))
  if (filter.album === id) set({ filter: { ...filter, album: null } })
}
export function addToAlbum(id: string): void {
  const { albums, selected } = get()
  setAlbums(albums.map((album) => (album.id === id ? { ...album, photos: [...new Set([...album.photos, ...selected])] } : album)))
  say(`Added ${selected.length} to ${albums.find((album) => album.id === id)?.name}.`)
}
export function takeFromAlbum(id: string): void {
  const { albums, selected } = get()
  const leaving = new Set(selected)
  setAlbums(albums.map((album) => (album.id === id ? { ...album, photos: album.photos.filter((photo) => !leaving.has(photo)) } : album)))
  set({ selected: [] })
}

export function addKeywords(words: string[]): void {
  update(get().selected, ({ keywords = [] }) => ({ keywords: [...keywords, ...words.filter((word) => !keywords.some((known) => known.toLowerCase() === word.toLowerCase()))] }))
}
export const removeKeyword = (word: string): void => update(get().selected, ({ keywords = [] }) => ({ keywords: keywords.filter((known) => known !== word) }))

/** Starts another version of the open photo with the same edits, and opens it. */
export async function addVersion(): Promise<void> {
  commit()
  const photo = activePhoto(get())
  if (!photo) return
  const made = await window.api.library.addVersion(photo.id)
  const { photos, albums, filter } = get()
  const last = photos.findLastIndex(({ path }) => path === photo.path)
  set({ photos: [...photos.slice(0, last + 1), made, ...photos.slice(last + 1)] })
  // Keep it in view when an album is showing.
  if (filter.album) setAlbums(albums.map((album) => (album.id === filter.album ? { ...album, photos: [...album.photos, made.id] } : album)))
  set({ selected: [made.id] })
  open(made.id)
}
export async function removeVersion(id: string): Promise<void> {
  const { photos, activeId, albums } = get()
  const gone = photos.find((photo) => photo.id === id)
  if (!gone) return
  if (activeId === id) {
    const first = photos.find((photo) => photo.path === gone.path && !photo.version)!
    set({ selected: [first.id] })
    open(first.id)
  }
  await window.api.library.removeVersion(id)
  forgetThumb(id)
  set({ photos: get().photos.filter((photo) => photo.id !== id), selected: get().selected.filter((other) => other !== id) })
  if (albums.some((album) => album.photos.includes(id))) setAlbums(albums.map((album) => ({ ...album, photos: album.photos.filter((other) => other !== id) })))
}
