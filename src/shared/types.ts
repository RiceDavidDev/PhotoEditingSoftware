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

export interface MaskLook {
  exposure: number
  contrast: number
  highlights: number
  shadows: number
  temp: number
  tint: number
  saturation: number
  clarity: number
}

/** One pass of the brush. */
export interface Stroke {
  /** x, y, x, y and so on, as fractions of the original file. */
  points: number[]
  /** Radius, as a fraction of half the photo's diagonal. */
  size: number
  /** 0 to 100. */
  softness: number
  erase: boolean
}

/** What the program can find in a photo by itself. */
export type Findable = 'subject' | 'sky'

/** A blemish, covered with a copy of a clean area nearby. */
export interface Spot {
  id: string
  points: number[]
  size: number
  /** How far away the clean area is, as fractions of the original file. */
  dx: number
  dy: number
}

/**
 * An adjustment that reaches only part of the photo. Positions are fractions of
 * the original file, so a mask stays on its subject when the photo is cropped,
 * turned or straightened.
 */
export interface Mask {
  id: string
  /** linear: full strength at the start point, none past the end point. */
  kind: 'linear' | 'radial' | 'brush'
  /** Start of a gradient, or center of a circle. */
  x: number
  y: number
  /** linear: the end point. radial: the two radii, as fractions of the width and height. */
  x2: number
  y2: number
  /** radial only, 0 to 100: how softly the edge fades. */
  feather: number
  invert: boolean
  /** brush only, oldest first. */
  strokes?: Stroke[]
  /** brush only: what the program found for it, and the id of the picture that shows where. */
  found?: Findable
  area?: string
  look: MaskLook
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
  dehaze: number
  texture: number
  /** 0 to 100, like the four below. */
  sharpen: number
  /** Smooths grainy brightness noise. */
  denoise: number
  /** Smooths blotches and speckles of color. */
  denoiseColor: number
  grain: number
  grainSize: number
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
    /** Positive straightens lines that bow outwards, as wide lenses make them. */
    distortion: number
    vertical: number
    horizontal: number
    crop: CropRect
  }
  /** Corrects what the lens did to the picture. An empty name means the lens the camera recorded. */
  lens: { on: boolean; name: string }
  masks: Mask[]
  spots: Spot[]
}

/** One entry in a photo's edit history. */
export interface Step {
  label: string
  /** When, in milliseconds. */
  at: number
  settings: DevelopSettings
  /** Other photos that changed in the same step. Kept until another photo is opened. */
  others?: Record<string, { before: DevelopSettings; after: DevelopSettings }>
}

export interface History {
  steps: Step[]
  /** The step the photo is at. Later ones have been undone. */
  position: number
}

export type Flag = 'pick' | 'reject' | null

/** What the catalog remembers about one photo. */
export interface PhotoRecord {
  rating: number
  flag: Flag
  keywords?: string[]
  /** Missing until the photo is first edited. */
  settings?: DevelopSettings
}

export interface Photo extends PhotoRecord {
  id: string
  path: string
  name: string
  isRaw: boolean
  /** 2 and up for extra versions of the same file. Missing for the first. */
  version?: number
  /** File modified time, in milliseconds. */
  modified: number
}

export interface Preset {
  id: string
  name: string
  settings: Partial<DevelopSettings>
}

/** A named set of photos, from any folder. A photo can be in several. */
export interface Album {
  id: string
  name: string
  /** Photo ids. */
  photos: string[]
}

export interface LibraryState {
  folders: string[]
  /** Photos added one by one instead of with their folder. */
  files: string[]
  photos: Photo[]
  presets: Preset[]
  albums: Album[]
}

/** Available as window.api in the Lightroom side. */
export interface AppApi {
  library: {
    load(): Promise<LibraryState>
    /** Shows a folder picker. Resolves to null if cancelled. */
    addFolder(): Promise<LibraryState | null>
    /** Adds dropped folders and photos. Resolves with the ids of the photos that came in. */
    addDropped(files: File[]): Promise<{ library: LibraryState; added: string[] }>
    /** Saves a merged photo where the person chooses, starting beside the photo "from". Null if cancelled. */
    saveMerged(from: string, name: string, bytes: Uint8Array<ArrayBuffer>): Promise<{ library: LibraryState; id: string } | null>
    /** Forgets every photo that was added one by one. The files stay untouched. */
    clearFiles(): Promise<LibraryState>
    /** Forgets the folder. Its photos and their saved edits stay untouched. */
    removeFolder(folder: string): Promise<LibraryState>
    saveRecord(id: string, record: PhotoRecord): Promise<void>
    savePresets(presets: Preset[]): Promise<void>
    saveAlbums(albums: Album[]): Promise<void>
    /** Adds another version of a photo, starting with the same edits. The file itself isn't copied. */
    addVersion(id: string): Promise<Photo>
    removeVersion(id: string): Promise<void>
    readPhoto(id: string): Promise<Uint8Array<ArrayBuffer>>
    /** Null until the photo is first edited. */
    readHistory(id: string): Promise<History | null>
    writeHistory(id: string, history: History): Promise<void>
    /** Areas found for masks, as grayscale PNGs. */
    readArea(id: string): Promise<Uint8Array<ArrayBuffer> | null>
    writeArea(id: string, png: Uint8Array): Promise<void>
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
