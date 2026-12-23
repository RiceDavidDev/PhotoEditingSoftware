import { MIXER_BANDS, type CurvePoint, type DevelopSettings, type MaskLook, type Wheel } from './types'

const line = (): CurvePoint[] => [{ x: 0, y: 0 }, { x: 1, y: 1 }]
const wheel = (): Wheel => ({ hue: 0, sat: 0, lum: 0 })

/** A fresh recipe that leaves the photo as it was shot. */
export function defaultSettings(): DevelopSettings {
  return {
    temp: 0,
    tint: 0,
    exposure: 0,
    contrast: 0,
    highlights: 0,
    shadows: 0,
    whites: 0,
    blacks: 0,
    clarity: 0,
    vibrance: 0,
    saturation: 0,
    dehaze: 0,
    texture: 0,
    sharpen: 0,
    denoise: 0,
    denoiseColor: 0,
    grain: 0,
    grainSize: 25,
    vignette: 0,
    curves: { rgb: line(), r: line(), g: line(), b: line() },
    mixer: Object.fromEntries(MIXER_BANDS.map((band) => [band, { h: 0, s: 0, l: 0 }])) as DevelopSettings['mixer'],
    grading: {
      shadows: wheel(),
      midtones: wheel(),
      highlights: wheel(),
      global: wheel(),
      blending: 50,
      balance: 0
    },
    geometry: {
      rotate: 0,
      flip: false,
      straighten: 0,
      distortion: 0,
      vertical: 0,
      horizontal: 0,
      crop: { x: 0, y: 0, w: 1, h: 1 }
    },
    lens: { on: false, name: '' },
    masks: [],
    spots: []
  }
}

/** A photo's recipe, with defaults for anything added since it was saved. */
export function fullSettings(saved: DevelopSettings | undefined): DevelopSettings {
  const defaults = defaultSettings()
  return { ...defaults, ...saved, geometry: { ...defaults.geometry, ...saved?.geometry } }
}

export const neutralLook = (): MaskLook => ({
  exposure: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  temp: 0,
  tint: 0,
  saturation: 0,
  clarity: 0
})

/**
 * Presets and copied settings carry the look of a photo, but not what only fits
 * that one picture: its crop, masks and healed spots. The lens correction comes along, but each photo uses its own lens.
 */
export function lookOnly(settings: DevelopSettings): Partial<DevelopSettings> {
  const { geometry: _geometry, masks: _masks, spots: _spots, lens, ...look } = structuredClone(settings)
  return { ...look, lens: { on: lens.on, name: '' } }
}

/** Compares two recipes, whatever order their entries were saved in. */
export function sameSettings(a: DevelopSettings, b: DevelopSettings): boolean {
  const sorted = (_key: string, value: unknown): unknown =>
    value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([x], [y]) => (x < y ? -1 : 1))) : value
  return JSON.stringify(fullSettings(a), sorted) === JSON.stringify(fullSettings(b), sorted)
}

export function isDefault(settings: DevelopSettings | undefined): boolean {
  return !settings || sameSettings(settings, defaultSettings())
}
