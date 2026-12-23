import { MIXER_BANDS, type CurvePoint, type DevelopSettings, type Wheel } from './types'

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
    sharpen: 0,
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
    geometry: { rotate: 0, flip: false, straighten: 0, crop: { x: 0, y: 0, w: 1, h: 1 } }
  }
}

/** A photo's recipe, with defaults for anything added since it was saved. */
export const fullSettings = (saved: DevelopSettings | undefined): DevelopSettings => ({ ...defaultSettings(), ...saved })

/** Presets and copied settings carry the look of a photo, never its crop. */
export function lookOnly(settings: DevelopSettings): Partial<DevelopSettings> {
  const { geometry: _geometry, ...look } = structuredClone(settings)
  return look
}

export function isDefault(settings: DevelopSettings | undefined): boolean {
  return !settings || JSON.stringify(settings) === JSON.stringify(defaultSettings())
}
