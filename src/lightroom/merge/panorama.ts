import type { Deep } from '../image/deep'
import { apply, type V3 } from './algebra'
import { rebend, type Scene, type View } from './cameras'
import { toHalf } from './half'
import { sampleCubic } from './sample'

/**
 * Joins the photos of a panorama. The directions the camera pointed are known by
 * now, so what is left is choosing a flat shape for the curved view, deciding
 * which photo to show where, and hiding the joins.
 */
export type Shape = 'flat' | 'cylinder' | 'sphere'

/** The joined picture at a small size, which everything is planned on. */
export interface Layout {
  shape: Shape
  /** Final pixels for each pixel of the small picture. */
  step: number
  width: number
  height: number
  /** Zoom of the finished picture, and where its middle is. */
  focal: number
  left: number
  top: number
  /** Which view to show at each small pixel, or -1. */
  labels: Int8Array
  /** Where there is any photo at all. */
  covered: Uint8Array
  /** Each view as the small picture sees it, after evening out brightness. */
  parts: Float32Array[]
  /** Brightness correction for each view and color, for square roots of light. */
  gains: V3[]
  /** The small picture with the joins blended away. */
  blended: Float32Array
}

const MOST_PIXELS = 64e6
const LONGEST = 16000

function toFlat(shape: Shape, [x, y, z]: V3, focal: number): [number, number] | null {
  if (shape === 'flat') return z > 0.15 ? [(focal * x) / z, (focal * y) / z] : null
  const around = Math.hypot(x, z)
  return [focal * Math.atan2(x, z), shape === 'sphere' ? focal * Math.atan2(y, around) : focal * Math.max(-3, Math.min(3, y / Math.max(1e-6, around)))]
}
function toDirection(shape: Shape, u: number, v: number, focal: number): V3 {
  if (shape === 'flat') return [u, v, focal]
  const [sin, cos] = [Math.sin(u / focal), Math.cos(u / focal)]
  if (shape === 'cylinder') return [sin, v / focal, cos]
  const down = v / focal
  return [sin * Math.cos(down), Math.sin(down), cos * Math.cos(down)]
}

/** Where a direction in the scene lands in a photo, or null if the camera faced away. */
function toPhoto(view: View, scene: Scene, direction: V3, out: Float32Array | number[], at: number): boolean {
  const [x, y, z] = apply(view.turn, direction)
  if (z <= 0.02 * Math.hypot(x, y)) return false
  // Far outside the photo, the lens formula means nothing and can fold back in.
  if (4 * (x * x + y * y) * scene.focal ** 2 > 2 * (view.width ** 2 + view.height ** 2) * z * z) return false
  const [px, py] = rebend((x / z) * scene.focal, (y / z) * scene.focal, view.width, view.height, scene.bend)
  out[at] = px
  out[at + 1] = py
  return true
}

/** The edges of the finished picture, and how wide a view it shows, in radians. */
function reach(scene: Scene, shape: Shape): { left: number; right: number; top: number; bottom: number; fits: boolean } {
  let [left, right, top, bottom, fits] = [Infinity, -Infinity, Infinity, -Infinity, true]
  for (const view of scene.views) {
    for (let j = 0; j <= 24; j++) {
      for (let i = 0; i <= 24; i++) {
        // Forward through the lens: undo the bend, then turn into the scene.
        const [dx, dy] = [(i / 24 - 0.5) * (view.width - 1), (j / 24 - 0.5) * (view.height - 1)]
        const s = 1 + (scene.bend * 4 * (dx * dx + dy * dy)) / (view.width ** 2 + view.height ** 2)
        const t = view.turn
        const [x, y, z] = [dx * s, dy * s, scene.focal]
        const spot = toFlat(shape, [t[0]! * x + t[3]! * y + t[6]! * z, t[1]! * x + t[4]! * y + t[7]! * z, t[2]! * x + t[5]! * y + t[8]! * z], scene.focal)
        if (!spot) {
          fits = false
          continue
        }
        left = Math.min(left, spot[0])
        right = Math.max(right, spot[0])
        top = Math.min(top, spot[1])
        bottom = Math.max(bottom, spot[1])
      }
    }
    // Straight up or down belongs to every column at once.
    for (const pole of [-1, 1]) {
      const spot = [0, 0]
      if (shape === 'sphere' && toPhoto(view, scene, [0, pole, 0], spot, 0) && spot[0]! >= 0 && spot[1]! >= 0 && spot[0]! < view.width && spot[1]! < view.height) {
        ;[left, right] = [-Math.PI * scene.focal, Math.PI * scene.focal]
        if (pole < 0) top = (-Math.PI / 2) * scene.focal
        else bottom = (Math.PI / 2) * scene.focal
      }
    }
  }
  return { left, right, top, bottom, fits }
}

/** The shapes that suit a scene, the best one first. */
export function shapesFor(scene: Scene): Shape[] {
  const { left, right, top, bottom } = reach(scene, 'sphere')
  const [wide, tall] = [(right - left) / scene.focal, (bottom - top) / scene.focal]
  const degree = Math.PI / 180
  const flat = reach(scene, 'flat').fits && wide < 130 * degree && tall < 130 * degree
  const cylinder = Math.max(-top, bottom) / scene.focal < 65 * degree
  const best: Shape = flat && Math.max(wide, tall) < 75 * degree ? 'flat' : cylinder && tall < 95 * degree ? 'cylinder' : 'sphere'
  return [best, ...(['cylinder', 'sphere', 'flat'] as const).filter((shape) => shape !== best && (shape !== 'flat' || flat) && (shape !== 'cylinder' || cylinder))]
}

/** A smaller copy, for the small picture. Averages squares, as square roots of light. */
function shrinkBy({ width, height, pixels }: Deep, by: number): { width: number; height: number; values: Float32Array } {
  const [w, h] = [Math.floor(width / by), Math.floor(height / by)]
  const values = new Float32Array(w * h * 3)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let j = 0; j < by; j++) {
        for (let i = 0; i < by; i++) {
          const from = ((y * by + j) * width + x * by + i) * 3
          const to = (y * w + x) * 3
          values[to]! += pixels[from]!
          values[to + 1]! += pixels[from + 1]!
          values[to + 2]! += pixels[from + 2]!
        }
      }
    }
  }
  for (let i = 0; i < values.length; i++) values[i]! /= by * by * 65535
  return { width: w, height: h, values }
}

const middle = (list: number[]): number => list.sort((a, b) => a - b)[list.length >> 1] ?? 0

export function planPanorama(scene: Scene, pictures: Deep[], shape: Shape, say: (text: string, done: number) => void): Layout {
  const bounds = reach(scene, shape)
  const area = (bounds.right - bounds.left) * (bounds.bottom - bounds.top)
  const longest = Math.max(bounds.right - bounds.left, bounds.bottom - bounds.top)
  const scale = Math.min(1, Math.sqrt(MOST_PIXELS / area), LONGEST / longest)
  const focal = scene.focal * scale
  const step = Math.max(1, Math.ceil(Math.sqrt((area * scale * scale) / 1.2e6)))
  const [left, top] = [bounds.left * scale, bounds.top * scale]
  const width = Math.floor(((bounds.right - bounds.left) * scale) / step)
  const height = Math.floor(((bounds.bottom - bounds.top) * scale) / step)
  if (!(width > 8 && height > 8)) throw new Error('These photos can’t be joined in this shape.')
  const count = width * height
  const views = scene.views

  // 1. Every photo, seen in the small picture.
  const depth = views.map(() => new Float32Array(count).fill(-1))
  const parts = views.map((view, k) => {
    say('Placing the photos', k / views.length)
    const by = Math.max(1, Math.round(step / scale))
    const small = shrinkBy(pictures[view.index]!, by)
    const part = new Float32Array(count * 3)
    // Leave out the very edge, so full-size pixels near it are sure to exist.
    const margin = (2.2 * step) / scale
    const spot = [0, 0]
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (!toPhoto(view, scene, toDirection(shape, left + (x + 0.5) * step, top + (y + 0.5) * step, focal), spot, 0)) continue
        const [px, py] = spot as [number, number]
        if (px < margin || py < margin || px > view.width - 1 - margin || py > view.height - 1 - margin) continue
        const at = y * width + x
        depth[k]![at] = 1 - Math.max(Math.abs((2 * px) / (view.width - 1) - 1), Math.abs((2 * py) / (view.height - 1) - 1))
        const [sx, sy] = [(px + 0.5) / by - 0.5, (py + 0.5) / by - 0.5]
        const x0 = Math.min(small.width - 2, Math.max(0, Math.floor(sx)))
        const y0 = Math.min(small.height - 2, Math.max(0, Math.floor(sy)))
        const [fx, fy] = [Math.min(1, Math.max(0, sx - x0)), Math.min(1, Math.max(0, sy - y0))]
        const i = (y0 * small.width + x0) * 3
        const row = small.width * 3
        const { values } = small
        for (let c = 0; c < 3; c++) {
          part[at * 3 + c] =
            (values[i + c]! * (1 - fx) + values[i + 3 + c]! * fx) * (1 - fy) + (values[i + row + c]! * (1 - fx) + values[i + row + 3 + c]! * fx) * fy
        }
      }
    }
    return part
  })

  // 2. Even out brightness and color: neighbors should agree where they overlap.
  say('Evening out the light', 0.5)
  const gains = evenOut(parts, depth, count)
  parts.forEach((part, k) => {
    for (let i = 0; i < part.length; i++) part[i]! *= gains[k]![i % 3]!
  })

  // 3. Choose which photo to show where.
  const labels = chooseSeams(parts, depth, width, height)
  const covered = Uint8Array.from(labels, (label) => (label >= 0 ? 1 : 0))
  // 4. Blend: broad tones over a wide area, fine detail over a narrow one.
  say('Hiding the joins', 0.8)
  const blended = blend(parts, depth, labels, width, height)
  // Reach one small pixel past the edge, where full-size pixels still exist.
  const wider = labels.slice()
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (labels[y * width + x]! >= 0) continue
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]] as const) {
        const [nx, ny] = [x + dx, y + dy]
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue
        const from = ny * width + nx
        const label = labels[from]!
        if (label < 0) continue
        wider[y * width + x] = label
        for (let c = 0; c < 3; c++) {
          blended[(y * width + x) * 3 + c] = blended[from * 3 + c]!
          parts[label]![(y * width + x) * 3 + c] = parts[label]![from * 3 + c]!
        }
        break
      }
    }
  }
  return { shape, step, width, height, focal, left, top, labels: wider, covered, parts, gains, blended }
}

function evenOut(parts: Float32Array[], depth: Float32Array[], count: number): V3[] {
  const n = parts.length
  const logs = [0, 1, 2].map((c) => {
    const rows = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 0.02 : 0)))
    const right = new Array<number>(n).fill(0)
    for (let a = 0; a < n; a++) {
      for (let b = a + 1; b < n; b++) {
        const ratios: number[] = []
        for (let i = 0; i < count; i += 3) {
          if (depth[a]![i]! < 0 || depth[b]![i]! < 0) continue
          const [p, q] = [parts[a]![i * 3 + c]!, parts[b]![i * 3 + c]!]
          if (p > 0.04 && q > 0.04 && p < 0.95 && q < 0.95) ratios.push(Math.log(p / q))
        }
        if (ratios.length < 40) continue
        const weight = Math.min(1, ratios.length / 5000) + 0.05
        const difference = middle(ratios)
        rows[a]![a]! += weight
        rows[b]![b]! += weight
        rows[a]![b]! -= weight
        rows[b]![a]! -= weight
        right[a]! -= weight * difference
        right[b]! += weight * difference
      }
    }
    return solveSmall(rows, right)
  })
  return parts.map((_, k) => [0, 1, 2].map((c) => Math.exp(logs[c]![k]!)) as V3)
}
function solveSmall(rows: number[][], right: number[]): number[] {
  const x = right.map(() => 0)
  // The table is mostly diagonal, so going around a few hundred times settles it.
  for (let round = 0; round < 600; round++) {
    for (let i = 0; i < x.length; i++) {
      let sum = right[i]!
      for (let j = 0; j < x.length; j++) if (j !== i) sum -= rows[i]![j]! * x[j]!
      x[i] = sum / rows[i]![i]!
    }
  }
  return x
}

/**
 * Grows each photo's area from the parts only it can show, moving through the
 * places where photos disagree first. The borders end up where they agree, so a
 * person who walked by is either there or not, never cut in half.
 */
function chooseSeams(parts: Float32Array[], depth: Float32Array[], width: number, height: number): Int8Array {
  const count = width * height
  const labels = new Int8Array(count).fill(-1)
  const favorite = new Int8Array(count).fill(-1)
  const cost = new Float32Array(count)
  const LEVELS = 512
  const queue: number[][] = Array.from({ length: LEVELS }, () => [])
  const seeds: number[] = []
  for (let i = 0; i < count; i++) {
    let [first, second, best] = [-1, -1, -1]
    let [low, high] = [[9, 9, 9], [-9, -9, -9]]
    for (let k = 0; k < parts.length; k++) {
      const d = depth[k]![i]!
      if (d < 0) continue
      if (d > first) [second, first, best] = [first, d, k]
      else if (d > second) second = d
      for (let c = 0; c < 3; c++) {
        const v = parts[k]![i * 3 + c]!
        low[c] = Math.min(low[c]!, v)
        high[c] = Math.max(high[c]!, v)
      }
    }
    if (best < 0) continue
    favorite[i] = best
    if (second < 0) seeds.push(i)
    else {
      cost[i] = Math.abs(high[0]! - low[0]!) + Math.abs(high[1]! - low[1]!) + Math.abs(high[2]! - low[2]!) + 0.15 * (first - second)
      if (first - second > 0.55) seeds.push(i)
    }
  }
  const spread = (i: number): void => {
    const label = labels[i]!
    const [x, y] = [i % width, Math.floor(i / width)]
    for (const next of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, y > 0 ? i - width : -1, y < height - 1 ? i + width : -1]) {
      if (next < 0 || labels[next]! >= 0 || depth[label]![next]! < 0) continue
      const level = Math.min(LEVELS - 1, Math.floor((cost[i]! + cost[next]!) * 200))
      queue[level]!.push(next * 128 + label)
      top = Math.max(top, level)
    }
  }
  let top = 0
  for (const i of seeds) labels[i] = favorite[i]!
  for (const i of seeds) spread(i)
  while (top >= 0) {
    const entry = queue[top]!.pop()
    if (entry === undefined) {
      top--
      continue
    }
    const [i, label] = [Math.floor(entry / 128), entry % 128]
    if (labels[i]! >= 0) continue
    labels[i] = label
    spread(i)
  }
  for (let i = 0; i < count; i++) if (labels[i]! < 0) labels[i] = favorite[i]!
  return labels
}

interface Layer {
  width: number
  height: number
  values: Float32Array
  channels: number
}
function half({ width, height, values, channels }: Layer): Layer {
  const [w, h] = [Math.ceil(width / 2), Math.ceil(height / 2)]
  const out = new Float32Array(w * h * channels)
  for (let y = 0; y < h; y++) {
    const [y0, y1] = [y * 2, Math.min(height - 1, y * 2 + 1)]
    for (let x = 0; x < w; x++) {
      const [x0, x1] = [x * 2, Math.min(width - 1, x * 2 + 1)]
      for (let c = 0; c < channels; c++) {
        out[(y * w + x) * channels + c] =
          (values[(y0 * width + x0) * channels + c]! + values[(y0 * width + x1) * channels + c]! + values[(y1 * width + x0) * channels + c]! + values[(y1 * width + x1) * channels + c]!) / 4
      }
    }
  }
  return { width: w, height: h, values: out, channels }
}
/** Calls back with the smooth, doubled-up value at every pixel of the larger size. */
function double(small: Layer, width: number, height: number, each: (index: number, value: number) => void): void {
  const { width: w, height: h, values, channels } = small
  for (let y = 0; y < height; y++) {
    const sy = Math.min(h - 1, Math.max(0, (y + 0.5) / 2 - 0.5))
    const y0 = Math.floor(sy)
    const y1 = Math.min(h - 1, y0 + 1)
    const fy = sy - y0
    for (let x = 0; x < width; x++) {
      const sx = Math.min(w - 1, Math.max(0, (x + 0.5) / 2 - 0.5))
      const x0 = Math.floor(sx)
      const x1 = Math.min(w - 1, x0 + 1)
      const fx = sx - x0
      for (let c = 0; c < channels; c++) {
        each(
          (y * width + x) * channels + c,
          (values[(y0 * w + x0) * channels + c]! * (1 - fx) + values[(y0 * w + x1) * channels + c]! * fx) * (1 - fy) +
            (values[(y1 * w + x0) * channels + c]! * (1 - fx) + values[(y1 * w + x1) * channels + c]! * fx) * fy
        )
      }
    }
  }
}

function blend(parts: Float32Array[], depth: Float32Array[], labels: Int8Array, width: number, height: number): Float32Array {
  const levels = Math.max(1, Math.min(6, Math.floor(Math.log2(Math.min(width, height) / 10))))
  const sums: Layer[] = []
  const totals: Float32Array[] = []
  for (let level = 0, [w, h] = [width, height]; level <= levels; level++, w = Math.ceil(w / 2), h = Math.ceil(h / 2)) {
    sums.push({ width: w, height: h, values: new Float32Array(w * h * 3), channels: 3 })
    totals.push(new Float32Array(w * h))
  }
  parts.forEach((part, k) => {
    if (!labels.includes(k)) return
    // The full-size drawing reads these too, right up to the borders.
    part.set(fillGaps(part, depth[k]!, width, height))
    const colors: Layer[] = [{ width, height, values: part, channels: 3 }]
    const shares: Layer[] = [{ width, height, values: Float32Array.from(labels, (label) => (label === k ? 1 : 0)), channels: 1 }]
    for (let level = 1; level <= levels; level++) {
      colors.push(half(colors[level - 1]!))
      shares.push(half(shares[level - 1]!))
    }
    for (let level = 0; level <= levels; level++) {
      const color = colors[level]!
      const detail = color.values.slice()
      if (level < levels) double(colors[level + 1]!, color.width, color.height, (i, value) => (detail[i]! -= value))
      const share = level === 0 ? shares[0]!.values : softer(shares[level]!)
      const sum = sums[level]!.values
      const total = totals[level]!
      for (let i = 0; i < share.length; i++) {
        const weight = share[i]!
        if (weight === 0) continue
        total[i]! += weight
        for (let c = 0; c < 3; c++) sum[i * 3 + c]! += weight * detail[i * 3 + c]!
      }
    }
  })
  sums.forEach(({ values }, level) => {
    const total = totals[level]!
    for (let i = 0; i < total.length; i++) if (total[i]! > 0) for (let c = 0; c < 3; c++) values[i * 3 + c]! /= total[i]!
  })
  let result = sums[levels]!
  for (let level = levels - 1; level >= 0; level--) {
    const finer = sums[level]!
    const values = finer.values
    double(result, finer.width, finer.height, (i, value) => (values[i]! += value))
    result = finer
  }
  return result.values
}

/** A light blur, so each level's borders are soft. */
function softer({ width, height, values }: Layer): Float32Array {
  const out = new Float32Array(values.length)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0
      for (let j = -1; j <= 1; j++) {
        for (let i = -1; i <= 1; i++) {
          sum += values[Math.min(height - 1, Math.max(0, y + j)) * width + Math.min(width - 1, Math.max(0, x + i))]! * (j ? 1 : 2) * (i ? 1 : 2)
        }
      }
      out[y * width + x] = sum / 16
    }
  }
  return out
}

/** Continues a photo smoothly past its edges, so blending never mixes in black. */
function fillGaps(part: Float32Array, depth: Float32Array, width: number, height: number): Float32Array {
  const layers: Layer[] = [{ width, height, channels: 4, values: new Float32Array(width * height * 4) }]
  const base = layers[0]!.values
  for (let i = 0; i < depth.length; i++) {
    if (depth[i]! < 0) continue
    for (let c = 0; c < 3; c++) base[i * 4 + c] = part[i * 3 + c]!
    base[i * 4 + 3] = 1
  }
  while (Math.max(layers.at(-1)!.width, layers.at(-1)!.height) > 1) layers.push(half(layers.at(-1)!))
  for (let level = layers.length - 1; level >= 0; level--) {
    const { values } = layers[level]!
    const above = layers[level + 1]
    const from = above ? new Float32Array(values.length) : null
    if (above) double(above, layers[level]!.width, layers[level]!.height, (i, value) => (from![i] = value))
    for (let i = 0; i < values.length; i += 4) {
      const share = values[i + 3]!
      for (let c = 0; c < 3; c++) values[i + c] = share >= 1 || !from ? values[i + c]! / Math.max(share, 1e-6) : values[i + c]! + (1 - share) * from[i + c]!
      values[i + 3] = 1
    }
  }
  const out = new Float32Array(part.length)
  for (let i = 0; i < depth.length; i++) for (let c = 0; c < 3; c++) out[i * 3 + c] = base[i * 4 + c]!
  return out
}

/** The largest rectangle with no empty corners: x, y, width, height, in small pixels. */
export function largestFull(covered: Uint8Array, width: number, height: number): [number, number, number, number] {
  let best: [number, number, number, number] = [0, 0, width, 0]
  const tall = new Int32Array(width + 1)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) tall[x] = covered[y * width + x] ? tall[x]! + 1 : 0
    const stack: number[] = []
    for (let x = 0; x <= width; x++) {
      while (stack.length && tall[stack.at(-1)!]! >= tall[x]!) {
        const h = tall[stack.pop()!]!
        const start = stack.length ? stack.at(-1)! + 1 : 0
        if (h * (x - start) > best[2] * best[3]) best = [start, y - h + 1, x - start, h]
      }
      stack.push(x)
    }
  }
  return best
}

/** The part to keep, in small pixels. */
export const frameOf = (layout: Layout, crop: boolean): [number, number, number, number] =>
  crop ? largestFull(layout.covered, layout.width, layout.height) : [0, 0, layout.width, layout.height]

export function previewPanorama(layout: Layout, crop: boolean): { width: number; height: number; halves: Uint16Array<ArrayBuffer> } {
  const [left, top, width, height] = frameOf(layout, crop)
  const halves = new Uint16Array(width * height * 3)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const from = (top + y) * layout.width + left + x
      if (!layout.covered[from]) continue
      for (let c = 0; c < 3; c++) halves[(y * width + x) * 3 + c] = toHalf(Math.max(0, layout.blended[from * 3 + c]!) ** 2)
    }
  }
  return { width, height, halves }
}

/**
 * The finished picture. The small picture already has the broad tones right, so
 * each photo only adds the fine detail that is missing from it.
 */
export function drawPanorama(scene: Scene, layout: Layout, pictures: Deep[], crop: boolean, say: (text: string, done: number) => void): { width: number; height: number; halves: Uint16Array<ArrayBuffer> } {
  const { step, labels, blended, covered } = layout
  const [frameX, frameY, frameW, frameH] = frameOf(layout, crop)
  const [width, height] = [frameW * step, frameH * step]
  // Square roots of light, times 8192: enough steps for smooth skies, with room above white.
  const UNIT = 8192
  const sums = new Int16Array(width * height * 3)
  const inside = (x: number, y: number): number => Math.min(layout.height - 1, Math.max(0, y)) * layout.width + Math.min(layout.width - 1, Math.max(0, x))
  const color = new Float32Array(3)

  scene.views.forEach((view, k) => {
    const { pixels, width: w, height: h } = pictures[view.index]!
    const part = layout.parts[k]!
    const gain = layout.gains[k]!
    const across = frameW + 2
    let above = new Float32Array(across * 2)
    let below = new Float32Array(across * 2)
    let aboveSeen = new Uint8Array(across)
    let belowSeen = new Uint8Array(across)
    const trace = (row: number, spots: Float32Array, seen: Uint8Array): void => {
      for (let x = 0; x < across; x++) {
        const direction = toDirection(layout.shape, layout.left + (frameX + x - 0.5) * step, layout.top + (row + 0.5) * step, layout.focal)
        seen[x] = toPhoto(view, scene, direction, spots, x * 2) ? 1 : 0
      }
    }
    trace(frameY - 1, below, belowSeen)
    // Each cell lies between the middles of four small pixels.
    for (let cy = -1; cy < frameH; cy++) {
      ;[above, below, aboveSeen, belowSeen] = [below, above, belowSeen, aboveSeen]
      trace(frameY + cy + 1, below, belowSeen)
      if (cy % 20 === 0) say('Joining', (k + cy / frameH) / scene.views.length)
      for (let cx = -1; cx < frameW; cx++) {
        const corners = [inside(frameX + cx, frameY + cy), inside(frameX + cx + 1, frameY + cy), inside(frameX + cx, frameY + cy + 1), inside(frameX + cx + 1, frameY + cy + 1)] as const
        const [i00, i10, i01, i11] = corners
        const [m00, m10, m01, m11] = [labels[i00] === k ? 1 : 0, labels[i10] === k ? 1 : 0, labels[i01] === k ? 1 : 0, labels[i11] === k ? 1 : 0]
        if (m00 + m10 + m01 + m11 === 0) continue
        // Next to the edge there is nothing on one side, so the rest counts in full.
        const outsideCorners = corners.some((i) => labels[i]! < 0)
        const a = cx + 1
        if (!(aboveSeen[a]! & aboveSeen[a + 1]! & belowSeen[a]! & belowSeen[a + 1]!)) continue
        const [x00, y00, x10, y10] = [above[a * 2]!, above[a * 2 + 1]!, above[a * 2 + 2]!, above[a * 2 + 3]!]
        const [x01, y01, x11, y11] = [below[a * 2]!, below[a * 2 + 1]!, below[a * 2 + 2]!, below[a * 2 + 3]!]
        for (let j = 0; j < step; j++) {
          const oy = Math.ceil((cy + 0.5) * step - 0.5) + j
          if (oy < 0 || oy >= height) continue
          const ty = (oy + 0.5) / step - 0.5 - cy
          for (let i = 0; i < step; i++) {
            const ox = Math.ceil((cx + 0.5) * step - 0.5) + i
            if (ox < 0 || ox >= width) continue
            const tx = (ox + 0.5) / step - 0.5 - cx
            const [w00, w10, w01, w11] = [(1 - tx) * (1 - ty), tx * (1 - ty), (1 - tx) * ty, tx * ty]
            let share = m00 * w00 + m10 * w10 + m01 * w01 + m11 * w11
            if (outsideCorners) {
              let known = 0
              if (labels[i00]! >= 0) known += w00
              if (labels[i10]! >= 0) known += w10
              if (labels[i01]! >= 0) known += w01
              if (labels[i11]! >= 0) known += w11
              share = known > 0 ? share / known : 0
            }
            if (share === 0) continue
            const px = x00 * w00 + x10 * w10 + x01 * w01 + x11 * w11
            const pyy = y00 * w00 + y10 * w10 + y01 * w01 + y11 * w11
            sampleCubic(pixels, w, h, Math.min(w - 1, Math.max(0, px)), Math.min(h - 1, Math.max(0, pyy)), color)
            const at = (oy * width + ox) * 3
            for (let c = 0; c < 3; c++) {
              const broad = part[i00 * 3 + c]! * w00 + part[i10 * 3 + c]! * w10 + part[i01 * 3 + c]! * w01 + part[i11 * 3 + c]! * w11
              sums[at + c]! += Math.round(share * ((color[c]! / 65535) * gain[c]! - broad) * UNIT)
            }
          }
        }
      }
    }
  })
  say('Finishing', 0.95)
  const halves = new Uint16Array(sums.length)
  for (let y = 0; y < height; y++) {
    const sy = frameY + (y + 0.5) / step - 0.5
    const y0 = Math.floor(sy)
    const fy = sy - y0
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 3
      if (!covered[(frameY + Math.floor(y / step)) * layout.width + frameX + Math.floor(x / step)]) continue
      const sx = frameX + (x + 0.5) / step - 0.5
      const x0 = Math.floor(sx)
      const fx = sx - x0
      const [i00, i10, i01, i11] = [inside(x0, y0), inside(x0 + 1, y0), inside(x0, y0 + 1), inside(x0 + 1, y0 + 1)]
      for (let c = 0; c < 3; c++) {
        const broad = (blended[i00 * 3 + c]! * (1 - fx) + blended[i10 * 3 + c]! * fx) * (1 - fy) + (blended[i01 * 3 + c]! * (1 - fx) + blended[i11 * 3 + c]! * fx) * fy
        halves[at + c] = toHalf(Math.max(0, broad + sums[at + c]! / UNIT) ** 2)
      }
    }
  }
  return { width, height, halves }
}
