/** Small matrix helpers. A 3 by 3 matrix is nine numbers, row by row. */
export type M3 = number[]
export type V3 = [number, number, number]

export const IDENTITY: M3 = [1, 0, 0, 0, 1, 0, 0, 0, 1]
export const multiply = (a: M3, b: M3): M3 =>
  Array.from({ length: 9 }, (_, i) => {
    const row = i - (i % 3)
    return a[row]! * b[i % 3]! + a[row + 1]! * b[(i % 3) + 3]! + a[row + 2]! * b[(i % 3) + 6]!
  })
export const transpose = (m: M3): M3 => [m[0]!, m[3]!, m[6]!, m[1]!, m[4]!, m[7]!, m[2]!, m[5]!, m[8]!]
export const apply = (m: M3, [x, y, z]: V3): V3 => [
  m[0]! * x + m[1]! * y + m[2]! * z,
  m[3]! * x + m[4]! * y + m[5]! * z,
  m[6]! * x + m[7]! * y + m[8]! * z
]
export const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
export const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export function normalize(v: V3): V3 {
  const length = Math.hypot(...v) || 1
  return [v[0] / length, v[1] / length, v[2] / length]
}
export function invert(m: M3): M3 {
  const [a, b, c, d, e, f, g, h, i] = m as [number, number, number, number, number, number, number, number, number]
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
  return [e * i - f * h, c * h - b * i, b * f - c * e, f * g - d * i, a * i - c * g, c * d - a * f, d * h - e * g, b * g - a * h, a * e - b * d].map((v) => v / det)
}

/** Solves a set of linear equations, or returns null when they have no single answer. */
export function solve(rows: number[][], right: number[]): number[] | null {
  const n = right.length
  const a = rows.map((row, i) => [...row, right[i]!])
  for (let c = 0; c < n; c++) {
    let best = c
    for (let r = c + 1; r < n; r++) if (Math.abs(a[r]![c]!) > Math.abs(a[best]![c]!)) best = r
    if (Math.abs(a[best]![c]!) < 1e-14) return null
    ;[a[c], a[best]] = [a[best]!, a[c]!]
    for (let r = c + 1; r < n; r++) {
      const factor = a[r]![c]! / a[c]![c]!
      if (factor !== 0) for (let k = c; k <= n; k++) a[r]![k]! -= factor * a[c]![k]!
    }
  }
  const x = new Array<number>(n).fill(0)
  for (let r = n - 1; r >= 0; r--) {
    let sum = a[r]![n]!
    for (let k = r + 1; k < n; k++) sum -= a[r]![k]! * x[k]!
    x[r] = sum / a[r]![r]!
  }
  return x
}

/** A turn around an axis. The length of the vector is the angle. */
export function rotation(v: V3): M3 {
  const angle = Math.hypot(...v)
  if (angle < 1e-12) return [...IDENTITY]
  const [x, y, z] = normalize(v)
  const [s, c] = [Math.sin(angle), Math.cos(angle)]
  const t = 1 - c
  return [t * x * x + c, t * x * y - s * z, t * x * z + s * y, t * x * y + s * z, t * y * y + c, t * y * z - s * x, t * x * z - s * y, t * y * z + s * x, t * z * z + c]
}

/** The pure turn closest to a matrix. */
export function nearestRotation(m: M3): M3 {
  const det = dot([m[0]!, m[1]!, m[2]!], cross([m[3]!, m[4]!, m[5]!], [m[6]!, m[7]!, m[8]!]))
  let r = m.map((v) => v / Math.cbrt(det))
  // Averaging a matrix with its own inverse, flipped, settles on the turn.
  for (let i = 0; i < 40; i++) {
    const other = transpose(invert(r))
    r = r.map((v, k) => (v + other[k]!) / 2)
  }
  return r
}

/** The direction in which a symmetric matrix is smallest. */
export function smallestDirection(m: M3): V3 {
  // Shift it so that the smallest becomes the largest, then multiply over and over.
  const size = m.reduce((sum, v) => sum + Math.abs(v), 0) + 1e-9
  const flipped = m.map((v, i) => (i % 4 === 0 ? size : 0) - v)
  let v: V3 = normalize([0.31, 0.93, 0.17])
  let power = flipped.map((value) => value / size)
  for (let i = 0; i < 14; i++) {
    power = multiply(power, power)
    const most = Math.max(...power.map(Math.abs))
    power = power.map((value) => value / most)
  }
  v = normalize(apply(power, v))
  return v
}
