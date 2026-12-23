import type { CurvePoint, DevelopSettings } from '@shared/types'

/**
 * Turns the points of a tone curve into a smooth function. Uses monotone cubic
 * interpolation (Fritsch and Carlson), which never overshoots between points,
 * so dragging one point can't make a neighboring tone jump.
 */
export function curveFunction(points: CurvePoint[]): (x: number) => number {
  const p = [...points].sort((a, b) => a.x - b.x)
  const n = p.length
  if (n === 0) return (x) => x
  if (n === 1) return () => p[0]!.y
  const slope: number[] = []
  for (let i = 0; i < n - 1; i++) slope.push((p[i + 1]!.y - p[i]!.y) / Math.max(1e-6, p[i + 1]!.x - p[i]!.x))
  const tangent = p.map((_, i) => {
    if (i === 0) return slope[0]!
    if (i === n - 1) return slope[n - 2]!
    return slope[i - 1]! * slope[i]! <= 0 ? 0 : (slope[i - 1]! + slope[i]!) / 2
  })
  for (let i = 0; i < n - 1; i++) {
    if (slope[i] === 0) {
      tangent[i] = tangent[i + 1] = 0
      continue
    }
    const a = tangent[i]! / slope[i]!
    const b = tangent[i + 1]! / slope[i]!
    const size = Math.hypot(a, b)
    if (size > 3) {
      tangent[i] = (3 * a * slope[i]!) / size
      tangent[i + 1] = (3 * b * slope[i]!) / size
    }
  }
  return (x) => {
    if (x <= p[0]!.x) return p[0]!.y
    if (x >= p[n - 1]!.x) return p[n - 1]!.y
    let i = 0
    while (x > p[i + 1]!.x) i++
    const width = Math.max(1e-6, p[i + 1]!.x - p[i]!.x)
    const t = (x - p[i]!.x) / width
    const t2 = t * t
    const t3 = t2 * t
    return (
      (2 * t3 - 3 * t2 + 1) * p[i]!.y +
      (t3 - 2 * t2 + t) * width * tangent[i]! +
      (3 * t2 - 2 * t3) * p[i + 1]!.y +
      (t3 - t2) * width * tangent[i + 1]!
    )
  }
}

export const LUT_SIZE = 1024

/** Bakes all four curves into one table that the GPU reads as a texture. */
export function bakeCurves(curves: DevelopSettings['curves']): Float32Array {
  const all = curveFunction(curves.rgb)
  const channels = [curves.r, curves.g, curves.b].map(curveFunction)
  const table = new Float32Array(LUT_SIZE * 4)
  for (let i = 0; i < LUT_SIZE; i++) {
    const v = all(i / (LUT_SIZE - 1))
    channels.forEach((channel, c) => (table[i * 4 + c] = channel(v)))
    table[i * 4 + 3] = 1
  }
  return table
}
