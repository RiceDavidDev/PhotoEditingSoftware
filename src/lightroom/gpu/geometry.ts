import type { CropRect, DevelopSettings } from '@shared/types'
import type { Optics } from '../lens/lens'

type Geometry = DevelopSettings['geometry']

export const FULL_CROP: CropRect = { x: 0, y: 0, w: 1, h: 1 }

/** Size of the photo after quarter turns, before cropping. */
export function turnedSize(width: number, height: number, geometry: Geometry): [number, number] {
  return geometry.rotate % 2 ? [height, width] : [width, height]
}

/** Size of the finished photo, in source pixels. */
export function outputSize(width: number, height: number, geometry: Geometry): [number, number] {
  const [w, h] = turnedSize(width, height, geometry)
  return [Math.max(1, Math.round(w * geometry.crop.w)), Math.max(1, Math.round(h * geometry.crop.h))]
}

/**
 * Maps a position in the finished photo to a position in the original file.
 * Both are fractions from the top left. Returns [a, b, c, d, e, f] so that
 * sourceX = a*x + b*y + c and sourceY = d*x + e*y + f.
 *
 * The shader works backwards like this because it asks, for every output
 * pixel, "where did I come from?", which leaves no gaps.
 */
export function outputToSource(width: number, height: number, geometry: Geometry): number[] {
  const [w, h] = turnedSize(width, height, geometry)
  const angle = (-geometry.straighten * Math.PI) / 180
  // Zoom in just enough that a tilted photo has no empty corners.
  const zoom = Math.cos(angle) + Math.abs(Math.sin(angle)) * Math.max(w / h, h / w)
  const cos = Math.cos(angle) / zoom
  const sin = Math.sin(angle) / zoom
  const map = (u: number, v: number): [number, number] => {
    const px = (geometry.crop.x + u * geometry.crop.w - 0.5) * w
    const py = (geometry.crop.y + v * geometry.crop.h - 0.5) * h
    let x = (px * cos - py * sin) / w
    let y = (px * sin + py * cos) / h
    for (let turn = 0; turn < geometry.rotate; turn++) [x, y] = [y, -x]
    if (geometry.flip) x = -x
    return [x + 0.5, y + 0.5]
  }
  const [c, f] = map(0, 0)
  const [ac, df] = map(1, 0)
  const [bc, ef] = map(0, 1)
  return [ac - c, bc - c, c, df - f, ef - f, f]
}

/** Turns the photo a quarter clockwise, taking the crop and perspective along with it. */
export function turnCrop(geometry: Geometry): Partial<Geometry> {
  const { x, y, w, h } = geometry.crop
  return {
    rotate: ((geometry.rotate + 1) % 4) as Geometry['rotate'],
    horizontal: -geometry.vertical,
    vertical: geometry.horizontal,
    crop: { x: 1 - y - h, y: x, w: h, h: w }
  }
}

/**
 * Flips the finished photo left to right. The flip itself is applied to the
 * original file, so a quarter turn has to be turned the other way to match.
 */
export function mirror(geometry: Geometry): Partial<Geometry> {
  const { crop } = geometry
  return {
    flip: !geometry.flip,
    rotate: ((4 - geometry.rotate) % 4) as Geometry['rotate'],
    straighten: -geometry.straighten,
    horizontal: -geometry.horizontal,
    crop: { ...crop, x: 1 - crop.x - crop.w }
  }
}

/** Everything the shader needs to find where an output pixel came from. */
export interface Warp {
  affine: number[]
  /** How strongly each direction tilts away, for perspective. */
  tilt: [number, number]
  bend: number
  /** Zoom that keeps empty corners out of view. */
  fill: number
  /** Width and height divided by half the diagonal, so that a corner is at radius 1. */
  shape: [number, number]
  /** What the lens did, or null to leave it alone. */
  optics: Optics | null
}

/** Applies perspective and lens bend to a source position measured from the center. */
function bendPoint(warp: Omit<Warp, 'fill' | 'affine'>, x: number, y: number): [number, number] {
  const away = 1 + warp.tilt[0] * x + warp.tilt[1] * y
  const px = x / away
  const py = y / away
  const r2 = (px * warp.shape[0]) ** 2 + (py * warp.shape[1]) ** 2
  let scale = 1 + warp.bend * r2
  if (warp.optics) {
    const r = Math.sqrt(r2) * scale
    const [a, b, c, d, e] = warp.optics.bend as [number, number, number, number, number]
    scale *= a + r * (b + r * (c + r * (d + r * e)))
  }
  return [px * scale, py * scale]
}

export function warpFor(width: number, height: number, geometry: Geometry, optics: Optics | null = null): Warp {
  // Sliders describe the photo as shown, so turn them to match the original file.
  let tilt: [number, number] = [geometry.horizontal * 0.006, geometry.vertical * 0.006]
  for (let turn = 0; turn < geometry.rotate; turn++) tilt = [tilt[1], -tilt[0]]
  if (geometry.flip) tilt = [-tilt[0], tilt[1]]
  const half = Math.hypot(width, height) / 2
  const partial = { tilt, bend: geometry.distortion * -0.002, shape: [width / half, height / half] as [number, number], optics }
  const warp: Warp = { ...partial, affine: outputToSource(width, height, geometry), fill: 1 }
  if (!optics && !geometry.distortion && !geometry.vertical && !geometry.horizontal) return warp

  // Find the largest view whose whole edge still lands inside the photo.
  const edge: [number, number][] = []
  for (let i = 0; i <= 16; i++) {
    const t = i / 16 - 0.5
    edge.push([t, -0.5], [t, 0.5], [-0.5, t], [0.5, t])
  }
  const fits = (fill: number): boolean =>
    edge.every(([x, y]) => bendPoint(partial, x * fill, y * fill).every((v) => Math.abs(v) <= 0.5))
  let low = 0.2
  let high = 1.6
  for (let i = 0; i < 24; i++) {
    const middle = (low + high) / 2
    if (fits(middle)) low = middle
    else high = middle
  }
  return { ...warp, fill: low }
}

/** The shader's lookup, in TypeScript: finished photo to original file. */
export function toSource(warp: Warp, u: number, v: number): [number, number] {
  const [a, b, c, d, e, f] = warp.affine as [number, number, number, number, number, number]
  const [x, y] = bendPoint(warp, (a * u + b * v + c - 0.5) * warp.fill, (d * u + e * v + f - 0.5) * warp.fill)
  return [x + 0.5, y + 0.5]
}

/** The reverse, found by stepping closer to the answer (Newton's method). */
export function fromSource(warp: Warp, x: number, y: number): [number, number] {
  let u = 0.5
  let v = 0.5
  for (let i = 0; i < 12; i++) {
    const [x0, y0] = toSource(warp, u, v)
    const step = 1e-4
    const [xu, yu] = toSource(warp, u + step, v)
    const [xv, yv] = toSource(warp, u, v + step)
    const a = (xu - x0) / step
    const b = (xv - x0) / step
    const c = (yu - y0) / step
    const d = (yv - y0) / step
    const det = a * d - b * c
    if (Math.abs(det) < 1e-9) break
    u += (d * (x - x0) - b * (y - y0)) / det
    v += (a * (y - y0) - c * (x - x0)) / det
  }
  return [u, v]
}
