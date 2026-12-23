import type { Deep } from '../image/deep'
import { multiply, solve, type M3 } from './algebra'

/**
 * Finds the same spots in two photos. Corners stand out in every direction, so
 * they can be recognized again: each gets a fingerprint of 256 yes or no
 * questions ("is this point brighter than that one?"), and matching photos share
 * many corners with nearly the same fingerprint.
 */

/** A small picture of brightness, in stops, so that a darker photo looks the same but shifted. */
export interface Gray {
  width: number
  height: number
  values: Float32Array
  /** How many photo pixels one of these is. */
  shrink: number
}

export function makeGray({ width, height, pixels, scale }: Deep, longEdge: number): Gray {
  const shrink = Math.max(1, Math.ceil(Math.max(width, height) / longEdge))
  const [w, h] = [Math.floor(width / shrink), Math.floor(height / shrink)]
  const values = new Float32Array(w * h)
  const unit = scale / 65535 ** 2 / shrink ** 2
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0
      for (let j = 0; j < shrink; j++) {
        let at = ((y * shrink + j) * width + x * shrink) * 3
        for (let i = 0; i < shrink; i++, at += 3) sum += 0.25 * pixels[at]! ** 2 + 0.6 * pixels[at + 1]! ** 2 + 0.15 * pixels[at + 2]! ** 2
      }
      values[y * w + x] = Math.log2(sum * unit + 0.001)
    }
  }
  return { width: w, height: h, values, shrink }
}

function halve({ width, height, values, shrink }: Gray): Gray {
  const [w, h] = [width >> 1, height >> 1]
  const out = new Float32Array(w * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const at = y * 2 * width + x * 2
      out[y * w + x] = (values[at]! + values[at + 1]! + values[at + width]! + values[at + width + 1]!) / 4
    }
  }
  return { width: w, height: h, values: out, shrink: shrink * 2 }
}

function soften(values: Float32Array, width: number, height: number, sigma: number): Float32Array {
  const radius = Math.ceil(sigma * 2.5)
  const weights = Array.from({ length: radius * 2 + 1 }, (_, i) => Math.exp(-((i - radius) ** 2) / (2 * sigma * sigma)))
  const total = weights.reduce((sum, w) => sum + w, 0)
  const pass = (from: Float32Array, step: number, along: (i: number) => number, count: number): Float32Array => {
    const out = new Float32Array(from.length)
    for (let i = 0; i < from.length; i++) {
      const position = along(i)
      let sum = 0
      for (let k = -radius; k <= radius; k++) {
        const offset = Math.min(count - 1 - position, Math.max(-position, k))
        sum += from[i + offset * step]! * weights[k + radius]!
      }
      out[i] = sum / total
    }
    return out
  }
  return pass(pass(values, 1, (i) => i % width, width), width, (i) => (i / width) | 0, height)
}

export interface Corners {
  /** Positions in photo pixels: x, y, x, y and so on. */
  at: Float32Array
  /** Eight 32-bit numbers for each corner. */
  prints: Uint32Array
}

const REACH = 16
const QUESTIONS = (() => {
  let seed = 7
  const random = (): number => (seed = (seed * 48271) % 2147483647) / 2147483647
  const spot = (): number => Math.max(-REACH + 2, Math.min(REACH - 2, Math.round(Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random()) * 6)))
  return Int8Array.from({ length: 256 * 4 }, spot)
})()

function cornersOf(gray: Gray, most: number): { at: number[]; prints: number[] } {
  const { width: w, height: h, values, shrink } = gray
  const smooth = soften(values, w, h, 1)
  const [xx, yy, xy] = [new Float32Array(w * h), new Float32Array(w * h), new Float32Array(w * h)]
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x
      const dx = smooth[i + 1]! - smooth[i - 1]!
      const dy = smooth[i + w]! - smooth[i - w]!
      xx[i] = dx * dx
      yy[i] = dy * dy
      xy[i] = dx * dy
    }
  }
  const [a, b, c] = [soften(xx, w, h, 2), soften(yy, w, h, 2), soften(xy, w, h, 2)]
  // How much the picture changes in its least changing direction.
  const strength = new Float32Array(w * h)
  for (let i = 0; i < strength.length; i++) strength[i] = (a[i]! + b[i]!) / 2 - Math.sqrt(((a[i]! - b[i]!) / 2) ** 2 + c[i]! ** 2)

  // Take the strongest from every part of the photo, not all from one busy tree.
  const across = 14
  const down = Math.max(4, Math.round((across * h) / w))
  const cells: { i: number; s: number }[][] = Array.from({ length: across * down }, () => [])
  const edge = REACH + 1
  for (let y = edge; y < h - edge; y++) {
    for (let x = edge; x < w - edge; x++) {
      const i = y * w + x
      const s = strength[i]!
      if (s < 2e-5) continue
      let top = true
      for (let j = -3; j <= 3 && top; j++) for (let k = -3; k <= 3; k++) if (strength[i + j * w + k]! > s) { top = false; break }
      if (top) cells[Math.floor((y * down) / h) * across + Math.floor((x * across) / w)]!.push({ i, s })
    }
  }
  const each = Math.ceil(most / cells.length)
  const chosen = cells.flatMap((cell) => cell.sort((p, q) => q.s - p.s).slice(0, each))
  const broad = soften(values, w, h, 2)
  const at: number[] = []
  const prints: number[] = []
  for (const { i } of chosen) {
    at.push(((i % w) + 0.5) * shrink - 0.5, (Math.floor(i / w) + 0.5) * shrink - 0.5)
    for (let word = 0; word < 8; word++) {
      let bits = 0
      for (let bit = 0; bit < 32; bit++) {
        const q = (word * 32 + bit) * 4
        const first = broad[i + QUESTIONS[q]! + QUESTIONS[q + 1]! * w]!
        const second = broad[i + QUESTIONS[q + 2]! + QUESTIONS[q + 3]! * w]!
        bits = (bits << 1) | (first < second ? 1 : 0)
      }
      prints.push(bits >>> 0)
    }
  }
  return { at, prints }
}

export function findCorners(gray: Gray): Corners {
  const fine = cornersOf(gray, 1400)
  const coarse = cornersOf(halve(gray), 500)
  return { at: Float32Array.from([...fine.at, ...coarse.at]), prints: Uint32Array.from([...fine.prints, ...coarse.prints]) }
}

const ones = (n: number): number => {
  n -= (n >>> 1) & 0x55555555
  n = (n & 0x33333333) + ((n >>> 2) & 0x33333333)
  return (((n + (n >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24
}

/** Pairs of positions of the same spot: x and y in the first photo, then in the second. */
export type Pair = [number, number, number, number]

export function matchCorners(a: Corners, b: Corners): Pair[] {
  const [countA, countB] = [a.at.length / 2, b.at.length / 2]
  const best = new Int32Array(countB).fill(-1)
  const bestScore = new Int32Array(countB).fill(999)
  const found: [number, number, number][] = []
  for (let i = 0; i < countA; i++) {
    let [first, second, which] = [999, 999, -1]
    for (let j = 0; j < countB; j++) {
      let score = 0
      for (let k = 0; k < 8; k++) score += ones(a.prints[i * 8 + k]! ^ b.prints[j * 8 + k]!)
      if (score < bestScore[j]!) [bestScore[j], best[j]] = [score, i]
      if (score < first) {
        // The same corner found at two sizes is not a rival.
        const same = which >= 0 && Math.hypot(b.at[j * 2]! - b.at[which * 2]!, b.at[j * 2 + 1]! - b.at[which * 2 + 1]!) < 30
        if (!same) second = first
        ;[first, which] = [score, j]
      } else if (score < second && Math.hypot(b.at[j * 2]! - b.at[which * 2]!, b.at[j * 2 + 1]! - b.at[which * 2 + 1]!) >= 30) second = score
    }
    if (first < 72 && first < 0.85 * second) found.push([i, which, first])
  }
  return found.filter(([i, j]) => best[j] === i).map(([i, j]) => [a.at[i * 2]!, a.at[i * 2 + 1]!, b.at[j * 2]!, b.at[j * 2 + 1]!])
}

export function move(m: M3, x: number, y: number): [number, number] {
  const z = m[6]! * x + m[7]! * y + m[8]!
  return [(m[0]! * x + m[1]! * y + m[2]!) / z, (m[3]! * x + m[4]! * y + m[5]!) / z]
}

/** The tilt, turn and shift that best carries the first positions onto the second. */
export function fitMove(pairs: Pair[], weights?: number[]): M3 | null {
  // Centering the numbers first keeps rounding errors away.
  const center = [0, 1, 2, 3].map((k) => pairs.reduce((sum, p) => sum + p[k]!, 0) / pairs.length)
  const spread = Math.max(1, ...pairs.map((p) => Math.max(Math.abs(p[0] - center[0]!), Math.abs(p[1] - center[1]!), Math.abs(p[2] - center[2]!), Math.abs(p[3] - center[3]!))))
  const rows = Array.from({ length: 8 }, () => new Array<number>(8).fill(0))
  const right = new Array<number>(8).fill(0)
  pairs.forEach((p, n) => {
    const [x, y, u, v] = p.map((value, k) => (value - center[k]!) / spread) as Pair
    const w = weights?.[n] ?? 1
    for (const [row, goal] of [[[x, y, 1, 0, 0, 0, -u * x, -u * y], u], [[0, 0, 0, x, y, 1, -v * x, -v * y], v]] as [number[], number][]) {
      for (let i = 0; i < 8; i++) {
        right[i]! += w * row[i]! * goal
        for (let j = 0; j < 8; j++) rows[i]![j]! += w * row[i]! * row[j]!
      }
    }
  })
  const h = solve(rows, right)
  if (!h) return null
  const into: M3 = [1 / spread, 0, -center[0]! / spread, 0, 1 / spread, -center[1]! / spread, 0, 0, 1]
  const back: M3 = [spread, 0, center[2]!, 0, spread, center[3]!, 0, 0, 1]
  const m = multiply(back, multiply([...h, 1], into))
  return m.map((value) => value / m[8]!)
}

const miss = (m: M3, [x, y, u, v]: Pair): number => {
  const [a, b] = move(m, x, y)
  return Math.hypot(a - u, b - v)
}

/**
 * Many matches are wrong. This guesses a movement from four at a time, and
 * keeps the guess that the most other matches agree with.
 */
export function agree(pairs: Pair[], tolerance: number): { m: M3; kept: Pair[] } | null {
  if (pairs.length < 8) return null
  let seed = 11
  const pick = (): Pair => pairs[(seed = (seed * 48271) % 2147483647) % pairs.length]!
  let best: Pair[] = []
  for (let round = 0; round < 3000; round++) {
    const four = [pick(), pick(), pick(), pick()]
    if (new Set(four).size < 4) continue
    const m = fitMove(four)
    if (!m || !m.every(Number.isFinite)) continue
    const kept = pairs.filter((pair) => miss(m, pair) < tolerance)
    if (kept.length > best.length) best = kept
    if (round > 300 && best.length > pairs.length * 0.6) break
  }
  let m: M3 | null = null
  for (let i = 0; i < 5 && best.length >= 6; i++) {
    m = fitMove(best)
    if (!m) return null
    const fitted = m
    best = pairs.filter((pair) => miss(fitted, pair) < tolerance)
  }
  // By chance alone, some matches agree. Ask for clearly more than that.
  return m && best.length > 8 + pairs.length * 0.12 ? { m, kept: best } : null
}

function sample({ width, height, values }: Gray, x: number, y: number): number {
  const x0 = Math.min(width - 2, Math.max(0, Math.floor(x)))
  const y0 = Math.min(height - 2, Math.max(0, Math.floor(y)))
  const [fx, fy] = [x - x0, y - y0]
  const i = y0 * width + x0
  return (values[i]! * (1 - fx) + values[i + 1]! * fx) * (1 - fy) + (values[i + width]! * (1 - fx) + values[i + width + 1]! * fx) * fy
}

/** Slides a small patch around each match until it fits to a fraction of a pixel. */
export function sharpen(a: Gray, b: Gray, m: M3, pairs: Pair[], most: number): Pair[] {
  const R = 8
  const n = (R * 2 + 1) ** 2
  const out: Pair[] = []
  const stride = Math.max(1, pairs.length / most)
  for (let index = 0; index < pairs.length; index += stride) {
    const [ax, ay] = pairs[Math.floor(index)]!
    const cx = Math.round((ax + 0.5) / a.shrink - 0.5)
    const cy = Math.round((ay + 0.5) / a.shrink - 0.5)
    if (cx < R + 1 || cy < R + 1 || cx > a.width - R - 2 || cy > a.height - R - 2) continue
    const [px, py] = [(cx + 0.5) * a.shrink - 0.5, (cy + 0.5) * a.shrink - 0.5]
    const target = new Float32Array(n)
    const place = new Float32Array(n * 2)
    let mean = 0
    let inside = true
    for (let j = -R, k = 0; j <= R; j++) {
      for (let i = -R; i <= R; i++, k++) {
        mean += target[k] = a.values[(cy + j) * a.width + cx + i]!
        const [u, v] = move(m, px + i * a.shrink, py + j * a.shrink)
        const x = (place[k * 2] = (u + 0.5) / b.shrink - 0.5)
        const y = (place[k * 2 + 1] = (v + 0.5) / b.shrink - 0.5)
        if (x < 6 || y < 6 || x > b.width - 7 || y > b.height - 7) inside = false
      }
    }
    if (!inside) continue
    mean /= n
    let [dx, dy, likeness] = [0, 0, 0]
    for (let round = 0; round < 12; round++) {
      let [gxx, gyy, gxy, ex, ey, other, saa, sbb, sab] = [0, 0, 0, 0, 0, 0, 0, 0, 0]
      const here = new Float32Array(n)
      for (let k = 0; k < n; k++) other += here[k] = sample(b, place[k * 2]! + dx, place[k * 2 + 1]! + dy)
      other /= n
      for (let k = 0; k < n; k++) {
        const [x, y] = [place[k * 2]! + dx, place[k * 2 + 1]! + dy]
        const gx = (sample(b, x + 0.5, y) - sample(b, x - 0.5, y))
        const gy = (sample(b, x, y + 0.5) - sample(b, x, y - 0.5))
        const [p, q] = [target[k]! - mean, here[k]! - other]
        const e = p - q
        gxx += gx * gx
        gyy += gy * gy
        gxy += gx * gy
        ex += gx * e
        ey += gy * e
        saa += p * p
        sbb += q * q
        sab += p * q
      }
      likeness = sab / Math.sqrt(saa * sbb + 1e-12)
      const det = gxx * gyy - gxy * gxy
      if (det < 1e-6) break
      const [sx, sy] = [(gyy * ex - gxy * ey) / det, (gxx * ey - gxy * ex) / det]
      dx += sx
      dy += sy
      if (Math.abs(sx) + Math.abs(sy) < 0.003 || Math.hypot(dx, dy) > 5) break
    }
    if (likeness < 0.85 || !(Math.hypot(dx, dy) <= 5)) continue
    const [u, v] = move(m, px, py)
    out.push([px, py, u + dx * b.shrink, v + dy * b.shrink])
  }
  return out
}

/** Fits a movement while paying less and less attention to matches that disagree. */
export function fitSteadily(pairs: Pair[]): M3 | null {
  let m = fitMove(pairs)
  for (let i = 0; i < 12 && m; i++) {
    const errors = pairs.map((pair) => miss(m!, pair))
    const typical = [...errors].sort((p, q) => p - q)[errors.length >> 1]! + 0.05
    m = fitMove(pairs, errors.map((e) => 1 / (1 + (e / (2 * typical)) ** 2) ** 2))
  }
  return m
}

/** How alike two pictures of the same size are where they lie on top of each other, from -1 to 1. */
export function likeness(a: Gray, b: Gray): number {
  if (a.width !== b.width || a.height !== b.height) return 0
  let [n, sa, sb, saa, sbb, sab] = [0, 0, 0, 0, 0, 0]
  for (let i = 0; i < a.values.length; i += 7) {
    const [p, q] = [a.values[i]!, b.values[i]!]
    n++
    sa += p
    sb += q
    saa += p * p
    sbb += q * q
    sab += p * q
  }
  return (sab - (sa * sb) / n) / Math.sqrt((saa - (sa * sa) / n) * (sbb - (sb * sb) / n) + 1e-9)
}

