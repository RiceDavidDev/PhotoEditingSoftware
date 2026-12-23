import type { CropRect, DevelopSettings } from '@shared/types'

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

/** Turns the photo a quarter clockwise, taking the crop along with it. */
export function turnCrop(geometry: Geometry): Partial<Geometry> {
  const { x, y, w, h } = geometry.crop
  return { rotate: ((geometry.rotate + 1) % 4) as Geometry['rotate'], crop: { x: 1 - y - h, y: x, w: h, h: w } }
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
    crop: { ...crop, x: 1 - crop.x - crop.w }
  }
}
