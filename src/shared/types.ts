/** Types used on both sides of the app: the main process and the window. */

export interface CurvePoint {
  x: number
  y: number
}

export const MIXER_BANDS = ['red', 'orange', 'yellow', 'green', 'aqua', 'blue', 'purple', 'magenta'] as const
export type MixerBand = (typeof MIXER_BANDS)[number]

export interface Wheel {
  /** Degrees, 0 to 360. */
  hue: number
  /** 0 to 100. */
  sat: number
  /** -100 to 100. */
  lum: number
}

export interface CropRect {
  /** All four are fractions of the rotated photo, 0 to 1, from the top left. */
  x: number
  y: number
  w: number
  h: number
}

/**
 * Every edit made on the Develop side. This is a recipe, not pixels: the
 * original file is never changed, and the GPU replays the recipe to draw it.
 * Sliders run from -100 to 100 unless noted.
 */
export interface DevelopSettings {
  temp: number
  tint: number
  /** Stops, -5 to 5. */
  exposure: number
  contrast: number
  highlights: number
  shadows: number
  whites: number
  blacks: number
  clarity: number
  vibrance: number
  saturation: number
  /** 0 to 100. */
  sharpen: number
  vignette: number
  curves: { rgb: CurvePoint[]; r: CurvePoint[]; g: CurvePoint[]; b: CurvePoint[] }
  mixer: Record<MixerBand, { h: number; s: number; l: number }>
  grading: {
    shadows: Wheel
    midtones: Wheel
    highlights: Wheel
    global: Wheel
    /** 0 to 100: how much the three tonal ranges overlap. */
    blending: number
    balance: number
  }
  geometry: {
    /** Clockwise quarter turns. */
    rotate: 0 | 1 | 2 | 3
    flip: boolean
    /** Degrees, -45 to 45. */
    straighten: number
    crop: CropRect
  }
}

export type Flag = 'pick' | 'reject' | null

/** What the catalog remembers about one photo. */
export interface PhotoRecord {
  rating: number
  flag: Flag
  /** Missing until the photo is first edited. */
  settings?: DevelopSettings
}

export interface Photo extends PhotoRecord {
  id: string
  path: string
  name: string
  isRaw: boolean
  /** File modified time, in milliseconds. */
  modified: number
}

export interface Preset {
  id: string
  name: string
  settings: Partial<DevelopSettings>
}

export interface LibraryState {
  folders: string[]
  photos: Photo[]
  presets: Preset[]
}

/** Available as window.api in the Lightroom side. */
export interface AppApi {
  library: {
    load(): Promise<LibraryState>
    /** Shows a folder picker. Resolves to null if cancelled. */
    addFolder(): Promise<LibraryState | null>
    /** Forgets the folder. Its photos and their saved edits stay untouched. */
    removeFolder(folder: string): Promise<LibraryState>
    saveRecord(id: string, record: PhotoRecord): Promise<void>
    savePresets(presets: Preset[]): Promise<void>
    readPhoto(id: string): Promise<Uint8Array<ArrayBuffer>>
    readThumb(id: string): Promise<Uint8Array<ArrayBuffer> | null>
    writeThumb(id: string, jpeg: Uint8Array): Promise<void>
  }
  /** Opens a finished PNG in the Photoshop side, as a separate program. */
  editInLayers(name: string, png: Uint8Array): Promise<void>
  export: {
    /** Shows a folder picker and remembers the choice for writeFile. */
    chooseFolder(): Promise<string | null>
    /** Writes into the chosen folder, adding a number rather than overwriting. */
    writeFile(name: string, bytes: Uint8Array): Promise<string>
    reveal(): Promise<void>
  }
}

export interface OpenedFile {
  name: string
  bytes: Uint8Array<ArrayBuffer>
}

/** Available as window.api in the Photoshop side. */
export interface PhotoshopApi {
  /** The photo sent over by the Lightroom side, if that is how this was opened. */
  initialFile(): Promise<OpenedFile | null>
  openFile(extensions: string[]): Promise<OpenedFile | null>
  /** Shows a save dialog. Resolves to the saved path, or null if cancelled. */
  saveFile(suggestedName: string, bytes: Uint8Array): Promise<string | null>
}
