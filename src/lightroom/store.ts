import { create } from 'zustand'
import { fullSettings, lookOnly, sameSettings } from '@shared/settings'
import type { DevelopSettings, Flag, LibraryState, Photo, Preset } from '@shared/types'
import { refreshThumb } from './library/thumbs'

export interface Filter {
  /** A folder's path, ONE_BY_ONE, or null for everything. */
  folder: string | null
  minRating: number
  flag: 'all' | 'pick' | 'reject' | 'unflagged'
}

/** Stands in for a folder path when showing photos that were added one by one. */
export const ONE_BY_ONE = ':files'

interface Store {
  ready: boolean
  view: 'library' | 'develop'
  folders: string[]
  files: string[]
  photos: Photo[]
  presets: Preset[]
  filter: Filter
  selected: string[]
  activeId: string | null
  /** Undo and redo steps for the photo that is open. */
  past: DevelopSettings[]
  future: DevelopSettings[]
  /** Settings as they were when the current drag began. */
  gesture: DevelopSettings | null
  copied: Partial<DevelopSettings> | null
  exporting: boolean
  message: string | null
}

export const useStore = create<Store>(() => ({
  ready: false,
  view: 'library',
  folders: [],
  files: [],
  photos: [],
  presets: [],
  filter: { folder: null, minRating: 0, flag: 'all' },
  selected: [],
  activeId: null,
  past: [],
  future: [],
  gesture: null,
  copied: null,
  exporting: false,
  message: null
}))

const { getState: get, setState: set } = useStore

let clearMessage: ReturnType<typeof setTimeout>
export function say(message: string): void {
  set({ message })
  clearTimeout(clearMessage)
  clearMessage = setTimeout(() => set({ message: null }), 6000)
}
export const complain = (error: unknown): void =>
  say(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(error))

export const settingsOf = (photo: Photo): DevelopSettings => fullSettings(photo.settings)
export const activePhoto = (state: Store): Photo | undefined => state.photos.find((photo) => photo.id === state.activeId)

/** The photos that pass the current filter, in library order. */
export function visiblePhotos(photos: Photo[], filter: Filter): Photo[] {
  const files = filter.folder === ONE_BY_ONE ? new Set(get().files) : null
  return photos.filter(
    (photo) =>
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
  set({ filter: { folder: null, minRating: 0, flag: 'all' } })
  // One photo dropped while developing is a request to develop that one.
  const stay = get().view === 'develop' && added.length === 1 && files.length === 1
  open(first, stay ? 'develop' : 'library')
  set({ selected: added })
  say(`${added.length} ${added.length === 1 ? 'photo' : 'photos'} added.`)
}

/** Changes photos in memory and saves their records to the catalog. */
function update(ids: string[], change: (photo: Photo) => Partial<Photo>, save = true): void {
  const changing = new Set(ids)
  const photos = get().photos.map((photo) => (changing.has(photo.id) ? { ...photo, ...change(photo) } : photo))
  set({ photos })
  if (save) for (const photo of photos) if (changing.has(photo.id)) persist(photo)
}

function persist({ id, rating, flag, settings }: Photo): void {
  window.api.library.saveRecord(id, { rating, flag, settings }).catch(complain)
}

/** Ratings and flags apply to the selection in the library, and to the open photo in Develop. */
const targets = (): string[] => {
  const { view, activeId, selected } = get()
  return view === 'develop' && activeId ? [activeId] : selected
}
export const rate = (rating: number): void => update(targets(), () => ({ rating }))
export const flag = (value: Flag): void => update(targets(), () => ({ flag: value }))

export function open(id: string, view = get().view): void {
  if (id !== get().activeId) set({ past: [], future: [], gesture: null })
  set({ activeId: id, selected: get().selected.includes(id) ? get().selected : [id], view })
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

/** Turns everything since the last commit into a single undo step, and saves it. */
export function commit(): void {
  const { gesture, past } = get()
  const photo = activePhoto(get())
  if (!photo || !gesture) return
  set({ gesture: null })
  if (sameSettings(gesture, settingsOf(photo))) return
  set({ past: [...past.slice(-99), gesture], future: [] })
  persist(photo)
}

export function edit(change: (settings: DevelopSettings) => DevelopSettings): void {
  commit()
  adjust(change)
  commit()
}

function travel(from: 'past' | 'future', to: 'past' | 'future'): void {
  commit()
  const photo = activePhoto(get())
  const target = get()[from].at(-1)
  if (!photo || !target) return
  set({ [from]: get()[from].slice(0, -1), [to]: [...get()[to], settingsOf(photo)] } as Partial<Store>)
  update([photo.id], () => ({ settings: target }))
}
export const undo = (): void => travel('past', 'future')
export const redo = (): void => travel('future', 'past')

/** Applies a look to the open photo in Develop, or to the whole selection in the library. */
export function applyLook(look: Partial<DevelopSettings>): void {
  if (get().view === 'develop') return edit((settings) => ({ ...settings, ...structuredClone(look) }))
  const ids = get().selected
  update(ids, (photo) => ({ settings: { ...settingsOf(photo), ...structuredClone(look) } }))
  // Undo steps belong to the version of the photo they were made on.
  if (get().activeId && ids.includes(get().activeId!)) set({ past: [], future: [] })
  for (const photo of get().photos) if (ids.includes(photo.id)) void refreshThumb(photo)
}

export function copyLook(): void {
  const photo = activePhoto(get())
  if (!photo) return
  set({ copied: lookOnly(settingsOf(photo)) })
  say('Settings copied. Select other photos and paste to apply them.')
}
export function pasteLook(): void {
  const { copied } = get()
  if (copied) applyLook(copied)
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
