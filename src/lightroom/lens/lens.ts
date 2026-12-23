import type { DevelopSettings } from '@shared/types'
import type { Details } from '../image/metadata'

export interface Lens {
  maker: string
  model: string
  mounts: string[]
  /** How much smaller the sensor was that the lens was measured on, compared with full frame. */
  crop: number
  aspect: number
  /** Distortion: focal length, then what to multiply 1, r, r², r³ and r⁴ by. */
  d: number[][]
  /** Color fringes: focal length, then three numbers for red and three for blue. */
  t: number[][]
  /** Dark corners: focal length, aperture, then three numbers. */
  v: number[][]
}

export interface LensData {
  /** Crop factor and lens mount, by camera model in lowercase. */
  cameras: Record<string, [number, string]>
  lenses: Lens[]
}

/**
 * A lens correction for one photo, ready for the shader. All are polynomials of
 * the distance from the center, where a corner is at 1.
 */
export interface Optics {
  bend: number[]
  red: number[]
  blue: number[]
  /** Brightness left at each distance: 1 + a r² + b r⁴ + c r⁶. */
  light: number[]
}

/** Splits a lens name into words and numbers, so that spelling differences don't matter. */
function words(name: string): string[] {
  return (name.toLowerCase().replace(/([a-z])(\d)/g, '$1 $2').replace(/(\d)([a-z])/g, '$1 $2').match(/[a-z]+|\d+(?:\.\d+)?/g) ?? [])
    .map((word) => (/^\d/.test(word) ? String(Number(word)) : word))
    .filter((word) => !['f', 'mm', 'lens'].includes(word))
}
const isNumber = (word: string): boolean => /^\d/.test(word)
const DASH = /(\d)\s*[-–]\s*(\d)/g

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
const camera = (data: LensData, details: Details): [number, string] | undefined => {
  const model = text(details['Model']).toLowerCase()
  return data.cameras[model] ?? data.cameras[`${text(details['Make']).toLowerCase()} ${model}`]
}

/** Finds the lens a photo was taken with. */
export function matchLens(data: LensData, details: Details): Lens | null {
  const body = camera(data, details)
  const name = text(details['LensModel'])
  if (!name) {
    // A compact camera has just one lens, listed under a mount of its own.
    const own = body ? data.lenses.filter(({ mounts }) => mounts.includes(body[1])) : []
    return own.length === 1 ? own[0]! : null
  }
  const wanted = words(name.replace(DASH, '$1 $2'))
  const numbers = wanted.filter(isNumber)
  if (numbers.length === 0) return null
  let best: Lens | null = null
  let bestScore = 0.55
  for (const lens of data.lenses) {
    const maker = words(lens.maker)
    const have = words(lens.model.replace(DASH, '$1 $2'))
    // 24-70 f/2.8 and 24-70 f/4 are different lenses, however alike the names look.
    if (have.filter(isNumber).join() !== numbers.join()) continue
    const a = new Set(wanted.filter((word) => !maker.includes(word)))
    const b = new Set(have.filter((word) => !maker.includes(word)))
    const both = [...a].filter((word) => b.has(word)).length
    let score = both / (a.size + b.size - both)
    if (body && lens.mounts.includes(body[1])) score += 0.1
    // Measured on a smaller sensor, the corners of this photo were never seen.
    if (body && lens.crop > body[0] * 1.05) score -= 0.08
    if (score > bestScore) {
      bestScore = score
      best = lens
    }
  }
  return best
}

/** Blends the two measurements on either side of a focal length. */
function between(rows: number[][], focal: number): number[] | null {
  const sorted = [...rows].sort((a, b) => a[0]! - b[0]!)
  if (sorted.length === 0) return null
  const after = sorted.findIndex((row) => row[0]! >= focal)
  if (after === 0) return sorted[0]!.slice(1)
  if (after < 0) return sorted.at(-1)!.slice(1)
  const [low, high] = [sorted[after - 1]!, sorted[after]!]
  const t = (focal - low[0]!) / (high[0]! - low[0]!)
  return low.slice(1).map((value, i) => value + (high[i + 1]! - value) * t)
}

/** Works out the correction for one photo from the lens, zoom and aperture used. */
export function opticsFor(data: LensData, lens: Lens, details: Details): Optics | null {
  const number = (key: string): number => (typeof details[key] === 'number' ? (details[key] as number) : 0)
  const focal = number('FocalLength') || lens.d[0]?.[0] || lens.v[0]?.[0] || lens.t[0]?.[0] || 0
  const equivalent = number('FocalLengthIn35mmFormat')
  const crop = camera(data, details)?.[0] ?? (equivalent && number('FocalLength') ? equivalent / number('FocalLength') : lens.crop)

  // The measurements call half the picture's short side 1. We call a corner 1.
  const corner = lens.crop / crop
  const short = corner * Math.hypot(1, lens.aspect)
  const rescale = (values: number[], unit: number): number[] => values.map((value, power) => value * unit ** power)

  const bend = between(lens.d, focal)
  const fringe = between(lens.t, focal)
  const aperture = number('FNumber')
  let light: number[] | null = null
  if (aperture > 0 && lens.v.length > 0) {
    // First blend along the aperture at each measured focal length, then between those.
    const zooms = [...new Set(lens.v.map((row) => row[0]!))]
    light = between(zooms.map((zoom) => [zoom, ...between(lens.v.filter((row) => row[0] === zoom).map((row) => row.slice(1)), aperture)!]), focal)
  }
  if (!bend && !fringe && !light) return null
  return {
    bend: rescale(bend ?? [1, 0, 0, 0, 0], short),
    red: rescale(fringe?.slice(0, 3) ?? [1, 0, 0], short),
    blue: rescale(fringe?.slice(3) ?? [1, 0, 0], short),
    light: (light ?? [0, 0, 0]).map((value, i) => value * corner ** (2 * (i + 1)))
  }
}

export const lensName = ({ maker, model }: Lens): string => (model.toLowerCase().startsWith(maker.toLowerCase()) ? model : `${maker} ${model}`)

/** Gives the correction for one photo, given its lens settings. */
export type OpticsOf = (choice: DevelopSettings['lens']) => Optics | null

export function opticsOf(data: LensData, details: Details): { found: Lens | null; optics: OpticsOf } {
  const found = matchLens(data, details)
  const known = new Map<string, Optics | null>()
  return {
    found,
    optics: ({ on, name }) => {
      if (!on) return null
      if (!known.has(name)) {
        const lens = name ? data.lenses.find((other) => lensName(other) === name) : found
        known.set(name, lens ? opticsFor(data, lens, details) : null)
      }
      return known.get(name)!
    }
  }
}
