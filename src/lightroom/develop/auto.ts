import { defaultSettings } from '@shared/settings'
import type { DevelopSettings } from '@shared/types'
import { whiteBalanceMatrix } from '../gpu/color'

const clamp = (v: number, low: number, high: number): number => Math.min(high, Math.max(low, v))
const toLinear = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)

/** Brightness, 0 to 1, that the given shares of pixels stay below. */
function percentiles(image: ImageData, shares: number[]): number[] {
  const counts = new Uint32Array(256)
  const total = image.data.length / 4
  for (let i = 0; i < image.data.length; i += 4) {
    counts[Math.round(0.2126 * image.data[i]! + 0.7152 * image.data[i + 1]! + 0.0722 * image.data[i + 2]!)]!++
  }
  return shares.map((share) => {
    let seen = 0
    for (let level = 0; level < 256; level++) if ((seen += counts[level]!) >= share * total) return level / 255
    return 1
  })
}

/**
 * Suggests settings for the Light sliders the way a person would: set the
 * overall brightness first, then rescue the ends, then stretch to fill the range.
 */
export function autoLight(settings: DevelopSettings, render: (settings: DevelopSettings) => ImageData): Partial<DevelopSettings> {
  const { contrast } = defaultSettings()
  const light = { exposure: 0, contrast, highlights: 0, shadows: 0, whites: 0, blacks: 0 }
  const measure = (...shares: number[]): number[] => percentiles(render({ ...settings, ...light, masks: [], vignette: 0, grain: 0 }), shares)

  const [middle] = measure(0.5) as [number]
  const wanted = Math.log2(toLinear(0.45) / Math.max(1e-4, toLinear(middle)))
  // Going only part of the way keeps night scenes looking like night.
  light.exposure = Math.round(clamp(wanted * 0.6, -1.5, 2) * 20) / 20

  const [dark, bright] = measure(0.1, 0.95) as [number, number]
  light.highlights = -Math.round(clamp((bright - 0.82) / 0.18, 0, 1) * 60)
  light.shadows = Math.round(clamp((0.14 - dark) / 0.14, 0, 1) * 35)

  const [low, high] = measure(0.005, 0.995) as [number, number]
  light.whites = Math.round(clamp((1 - high / 0.97) / 0.18, -0.3, 0.6) * 100)
  light.blacks = Math.round(clamp((0.01 - low) / 0.12, -0.5, 0.2) * 100)
  return light
}

/** Finds the temperature and tint that turn a color into a neutral gray. */
export function neutralize([r, g, b]: [number, number, number]): { temp: number; tint: number } {
  const error = (temp: number, tint: number): number => {
    const m = whiteBalanceMatrix(temp, tint)
    const [x, y, z] = [0, 3, 6].map((row) => Math.max(1e-6, m[row]! * r + m[row + 1]! * g + m[row + 2]! * b)) as [number, number, number]
    return Math.log(x / y) ** 2 + Math.log(z / y) ** 2
  }
  let best = { temp: 0, tint: 0 }
  // Search a coarse grid, then finer ones around the best answer so far.
  for (const step of [10, 2, 0.5]) {
    const center = best
    for (let i = -10; i <= 10; i++) {
      for (let j = -10; j <= 10; j++) {
        const temp = clamp(center.temp + i * step, -100, 100)
        const tint = clamp(center.tint + j * step, -100, 100)
        if (error(temp, tint) < error(best.temp, best.tint)) best = { temp, tint }
      }
    }
  }
  return { temp: Math.round(best.temp), tint: Math.round(best.tint) }
}
