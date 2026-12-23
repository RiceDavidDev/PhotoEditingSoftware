import { defaultSettings, lookOnly } from '@shared/settings'
import type { DevelopSettings, Preset } from '@shared/types'

/**
 * Each preset starts from neutral, so applying one replaces the previous look.
 * Noise and sharpening depend on the photo and not on the look, so they stay.
 */
function preset(name: string, change: (look: DevelopSettings) => void): Preset {
  const settings = defaultSettings()
  change(settings)
  const { denoise: _denoise, denoiseColor: _color, sharpen: _sharpen, ...look } = lookOnly(settings)
  return { id: `builtin-${name}`, name, settings: look }
}

export const BUILTIN_PRESETS: Preset[] = [
  preset('Punchy', (s) => {
    Object.assign(s, { contrast: 25, clarity: 20, vibrance: 25, blacks: -15, highlights: -20 })
  }),
  preset('Matte fade', (s) => {
    Object.assign(s, { contrast: -10, saturation: -15, highlights: -25 })
    s.curves.rgb = [{ x: 0, y: 0.09 }, { x: 0.25, y: 0.26 }, { x: 0.75, y: 0.77 }, { x: 1, y: 0.95 }]
  }),
  preset('Teal and orange', (s) => {
    Object.assign(s, { contrast: 12, vibrance: 15 })
    s.grading.shadows = { hue: 195, sat: 35, lum: 0 }
    s.grading.highlights = { hue: 35, sat: 30, lum: 0 }
  }),
  preset('Warm evening', (s) => {
    Object.assign(s, { temp: 22, tint: 4, highlights: -20, shadows: 15, vignette: -15 })
    s.grading.shadows = { hue: 20, sat: 15, lum: 0 }
  }),
  preset('Black and white', (s) => {
    Object.assign(s, { saturation: -100, contrast: 20, clarity: 15 })
  })
]
