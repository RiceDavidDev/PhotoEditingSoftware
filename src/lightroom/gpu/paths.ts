/**
 * Maths for painted strokes. Points are fractions of the original file, stored
 * flat as x, y, x, y. Sizes are measured against half the photo's diagonal, so
 * "shape" (see Warp) converts between the two.
 */
export type Point = [number, number]
type Shape = [number, number]

export const pairs = (flat: number[]): Point[] => Array.from({ length: flat.length / 2 }, (_, i) => [flat[i * 2]!, flat[i * 2 + 1]!])

/** The longest path the shaders accept in one go. */
export const MAX_POINTS = 64

/** Picks evenly spaced points when a path has too many. */
export function thin(points: Point[], most = MAX_POINTS): Point[] {
  if (points.length <= most) return points
  return Array.from({ length: most }, (_, i) => points[Math.round((i * (points.length - 1)) / (most - 1))]!)
}

/** Distance from a point to a path. */
export function distanceTo(path: Point[], [x, y]: Point, [sx, sy]: Shape): number {
  let best = Infinity
  path.forEach(([ax, ay], i) => {
    const [bx, by] = path[Math.min(i + 1, path.length - 1)]!
    const dx = (bx - ax) * sx
    const dy = (by - ay) * sy
    const px = (x - ax) * sx
    const py = (y - ay) * sy
    const length = dx * dx + dy * dy
    const t = length > 0 ? Math.min(1, Math.max(0, (px * dx + py * dy) / length)) : 0
    best = Math.min(best, Math.hypot(px - dx * t, py - dy * t))
  })
  return best
}

/** Points just outside a painted stroke, all the way around it. */
export function outline(path: Point[], radius: number, shape: Shape): Point[] {
  const reach = radius * 1.08
  const around: Point[] = []
  const steps = path.length === 1 ? 32 : 12
  path.forEach(([x, y], n) => {
    for (let i = 0; i < steps; i++) {
      const angle = (i / steps) * Math.PI * 2
      around.push([x + (Math.cos(angle) * reach) / shape[0], y + (Math.sin(angle) * reach) / shape[1]])
    }
    const next = path[n + 1]
    if (!next) return
    // Along both sides of the straight part up to the next point.
    const along = [(next[0] - x) * shape[0], (next[1] - y) * shape[1]] as const
    const length = Math.hypot(...along)
    if (length === 0) return
    const parts = Math.ceil(length / (radius * 0.4))
    for (let i = 0; i < parts; i++) {
      const t = (i + 0.5) / parts
      for (const side of [reach / length, -reach / length]) {
        around.push([x + (along[0] * t - along[1] * side) / shape[0], y + (along[1] * t + along[0] * side) / shape[1]])
      }
    }
  })
  // Parts of a stroke overlap; keep only the points that are outside all of it.
  return around.filter((point) => distanceTo(path, point, shape) >= reach * 0.985)
}

/** A square patch of the photo, read back from the graphics card. */
export interface Patch {
  pixels: Float32Array
  width: number
  height: number
  /** The photo area it covers, as fractions. */
  left: number
  top: number
  right: number
  bottom: number
}

/**
 * Finds a clean area to copy over a blemish. Good candidates look the same as
 * the blemish's surroundings around their edge, and have nothing odd inside.
 * Returns how far away the best one is.
 */
export function findSource(path: Point[], radius: number, shape: Shape, patch: Patch): Point {
  const { pixels, width, height } = patch
  const cell = (x: number, y: number): number => {
    const i = Math.floor(((x - patch.left) / (patch.right - patch.left)) * width)
    const j = Math.floor(((y - patch.top) / (patch.bottom - patch.top)) * height)
    return i < 0 || j < 0 || i >= width || j >= height ? -1 : (j * width + i) * 4
  }
  const inside: Point[] = []
  const ring: Point[] = []
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      const point: Point = [
        patch.left + ((i + 0.5) / width) * (patch.right - patch.left),
        patch.top + ((j + 0.5) / height) * (patch.bottom - patch.top)
      ]
      const d = distanceTo(path, point, shape)
      if (d < radius) inside.push(point)
      else if (d < radius * 1.6) ring.push(point)
    }
  }
  const look = (at: number, c: number): number => Math.sqrt(Math.max(0, pixels[at + c]!))
  const target = ring.map(([x, y]) => cell(x, y)).filter((at) => at >= 0)
  const mean = [0, 1, 2].map((c) => target.reduce((sum, at) => sum + look(at, c), 0) / Math.max(1, target.length))

  let best: Point = [(radius * 2.5) / shape[0], 0]
  let bestScore = Infinity
  for (const distance of [2.3, 3, 4, 5.2]) {
    for (let turn = 0; turn < 20; turn++) {
      const angle = (turn / 20) * Math.PI * 2
      const dx = (Math.cos(angle) * distance * radius) / shape[0]
      const dy = (Math.sin(angle) * distance * radius) / shape[1]
      // The copy must come from inside the photo, and not from the stroke itself.
      if (path.some(([x, y]) => distanceTo(path, [x + dx, y + dy], shape) < radius * 2.1)) continue
      let score = 0
      let whole = true
      for (const [x, y] of ring) {
        const from = cell(x + dx, y + dy)
        const to = cell(x, y)
        if (from < 0) whole = false
        if (from < 0 || to < 0) continue
        for (let c = 0; c < 3; c++) score += (look(from, c) - look(to, c)) ** 2 / ring.length
      }
      for (const [x, y] of inside) {
        const from = cell(x + dx, y + dy)
        if (from < 0) whole = false
        else for (let c = 0; c < 3; c++) score += (0.6 * (look(from, c) - mean[c]!) ** 2) / inside.length
      }
      // Prefer nearby areas when there is little to choose between them.
      score *= 1 + distance * 0.04
      if (whole && score < bestScore) {
        bestScore = score
        best = [dx, dy]
      }
    }
  }
  return best
}
