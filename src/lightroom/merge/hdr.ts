import { fit, type Deep } from '../image/deep'
import { IDENTITY, multiply, solve, type M3 } from './algebra'
import { agree, findCorners, fitSteadily, likeness, makeGray, matchCorners, move, sharpen } from './align'
import { toHalf } from './half'
import { sampleCubic } from './sample'

/**
 * HDR merging. A bright photo sees into the shadows but loses the sky, and a dark
 * one keeps the sky but loses the shadows. Dividing each by how much light it let
 * in makes them agree, and then every pixel can use whichever photos saw it best.
 */
export interface Shot {
  picture: Deep
  /** Whether the numbers are true amounts of light (RAW files), not a camera's finished look. */
  raw: boolean
  /** How much light the camera says it let in, in stops. Null when the file doesn't tell. */
  stops?: number | null
}

export interface HdrPlan {
  /** Which photo sets the framing and brightness: the middle one. */
  reference: number
  shots: {
    /** From a pixel in the reference to the same spot in this photo. */
    from: M3
    /** How much light it let in, next to the reference. */
    light: number
    /** Where something moved: 0 to 1 for each pixel of a small map. */
    still: Float32Array
  }[]
  map: { width: number; height: number; shrink: number }
  /** What the camera did to its light before storing it, in stops, from black to white. */
  look: number[]
}

const KNOTS = 24
/** Values are filed by how bright they look, which gives dark tones their fair share. */
const knotOf = (v: number): number => Math.min(1, Math.max(0, v)) ** (1 / 2.2) * (KNOTS - 1)
function lookAt(look: number[], v: number): number {
  const at = knotOf(v)
  const low = Math.min(KNOTS - 2, Math.floor(at))
  return look[low]! + (look[low + 1]! - look[low]!) * (at - low)
}
const smooth = (low: number, high: number, v: number): number => {
  const t = Math.min(1, Math.max(0, (v - low) / (high - low)))
  return t * t * (3 - 2 * t)
}
/** 1 for good values, falling to 0 for a pixel that is almost, or completely, white. */
const unclipped = (most: number): number => 1 - smooth(0.75, 0.95, most)

const middle = (list: number[]): number => [...list].sort((a, b) => a - b)[list.length >> 1] ?? 0

/** A photo carried onto the reference, as plain light, with a mark for pixels it doesn't reach. */
function carry({ width, height, pixels }: Deep, m: M3, w: number, h: number): Float32Array {
  const out = new Float32Array(w * h * 3).fill(-1)
  const color = new Float32Array(3)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [u, v] = move(m, x, y)
      if (u < 0 || v < 0 || u > width - 1 || v > height - 1) continue
      sampleCubic(pixels, width, height, u, v, color)
      for (let c = 0; c < 3; c++) out[(y * w + x) * 3 + c] = (color[c]! / 65535) ** 2
    }
  }
  return out
}

export const scaleMove = (m: M3, scale: number): M3 => {
  // Pixel centers sit at half numbers, so shrinking also shifts them a little.
  const shift = (scale - 1) / 2
  return multiply([1 / scale, 0, -shift / scale, 0, 1 / scale, -shift / scale, 0, 0, 1], multiply(m, [scale, 0, shift, 0, scale, shift, 0, 0, 1]))
}

export function planHdr(shots: Shot[], say: (text: string, done: number) => void): HdrPlan {
  const size = shots[0]!.picture
  if (shots.some(({ picture }) => picture.width !== size.width || picture.height !== size.height)) {
    throw new Error('HDR merging needs photos of the same size, taken from the same spot.')
  }
  // Put them in order of brightness.
  const small = shots.map(({ picture }) => fit(picture, 1500))
  const brightness = small.map(({ pixels }) => {
    let sum = 0
    for (let i = 1; i < pixels.length; i += 33) sum += pixels[i]!
    return sum
  })
  const order = shots.map((_, i) => i).sort((a, b) => brightness[a]! - brightness[b]!)
  const center = order.length >> 1
  const reference = order[center]!
  const { width, height } = small[reference]!
  const shrink = Math.round(size.width / width)

  // Line everything up with the reference, going through the neighbor in
  // brightness: photos far apart have little in common.
  const moves: M3[] = shots.map(() => IDENTITY)
  const grays = shots.map(({ picture }) => makeGray(picture, 3200))
  const looks = shots.map(({ picture }) => findCorners(makeGray(picture, 1600)))
  let done = 0
  const line = (position: number, toward: number): void => {
    const [here, neighbor] = [order[position]!, order[toward]!]
    say('Lining up the photos', done++ / shots.length)
    const found = agree(matchCorners(looks[neighbor]!, looks[here]!), Math.max(3, size.width / 500))
    const close = found && sharpen(grays[neighbor]!, grays[here]!, found.m, found.kept, 400)
    const m = close && close.length >= 12 ? fitSteadily(close) : found?.m
    const corners = [[0, 0], [size.width, 0], [0, size.height], [size.width, size.height]] as const
    const far = m ? Math.max(...corners.map(([x, y]) => Math.hypot(move(m, x, y)[0] - x, move(m, x, y)[1] - y))) : Infinity
    if (m && far < Math.hypot(size.width, size.height) * 0.25) moves[here] = far < 0.15 ? moves[neighbor]! : multiply(m, moves[neighbor]!)
    else if (likeness(makeGray(shots[neighbor]!.picture, 400), makeGray(shots[here]!.picture, 400)) > 0.5) moves[here] = moves[neighbor]!
    else throw new Error('These photos don’t seem to show the same view, so they can’t be merged to HDR.')
  }
  for (let i = center - 1; i >= 0; i--) line(i, i + 1)
  for (let i = center + 1; i < order.length; i++) line(i, i - 1)

  say('Comparing brightness', 0.8)
  const carried = small.map((picture, i) => carry(picture, scaleMove(moves[i]!, shrink), width, height))
  const { look, stops } = measureLight(shots, carried, order)
  const lights = stops.map((stop) => 2 ** (stop - stops[reference]!))
  const tables = lights.map((light) => tableFor(look, light))

  // Something that moved shows up as a patch that disagrees with the reference.
  const map = { width: Math.ceil(width / 4), height: Math.ceil(height / 4), shrink: shrink * 4 }
  const base = carried[reference]!
  const lit = (v: number, table: Float32Array): number => (v > 0 ? v * table[(Math.sqrt(v) * FINE + 0.5) | 0]! : 0)
  const luma = (p: Float32Array, i: number, table: Float32Array): number => 0.25 * lit(p[i]!, table) + 0.6 * lit(p[i + 1]!, table) + 0.15 * lit(p[i + 2]!, table)
  const stills = shots.map((_, n) => {
    const still = new Float32Array(map.width * map.height).fill(1)
    if (n === reference) return still
    const other = carried[n]!
    // Very dark tones are too rough to judge by, more so in files with 8 bits.
    const slack = (shots[n]!.raw ? 0.0004 : 0.006) * (1 + 1 / lights[n]!)
    const sums = [0, 1, 2].map(() => new Float32Array(still.length))
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 3
        const at = (y >> 2) * map.width + (x >> 2)
        if (other[i]! < 0) continue
        const mine = luma(other, i, tables[n]!)
        // White here means "at least this bright", which only matters if the reference is far darker.
        if (Math.max(other[i]!, other[i + 1]!, other[i + 2]!) > 0.85 && luma(base, i, tables[reference]!) > mine * 0.6) continue
        const clipped = Math.max(base[i]!, base[i + 1]!, base[i + 2]!) > 0.85
        // A white pixel only says "at least this bright".
        const theirs = clipped ? Math.max(mine, luma(base, i, tables[reference]!)) : luma(base, i, tables[reference]!)
        sums[0]![at]! += mine
        sums[1]![at]! += theirs
        sums[2]![at]! += 1
      }
    }
    const raw = still.slice()
    for (let y = 0; y < map.height; y++) {
      for (let x = 0; x < map.width; x++) {
        let [mine, theirs, count] = [0, 0, 0]
        for (let j = Math.max(0, y - 1); j <= Math.min(map.height - 1, y + 1); j++) {
          for (let k = Math.max(0, x - 1); k <= Math.min(map.width - 1, x + 1); k++) {
            mine += sums[0]![j * map.width + k]!
            theirs += sums[1]![j * map.width + k]!
            count += sums[2]![j * map.width + k]!
          }
        }
        if (count < 20) continue
        const difference = Math.max(0, Math.abs(mine - theirs) - slack * count) / (mine + theirs + 1e-6)
        raw[y * map.width + x] = 1 - smooth(0.07, 0.16, difference)
      }
    }
    // Reach a little past the edges of what moved, then soften.
    for (let y = 0; y < map.height; y++) {
      for (let x = 0; x < map.width; x++) {
        let least = 1
        for (let j = Math.max(0, y - 3); j <= Math.min(map.height - 1, y + 3); j++) for (let k = Math.max(0, x - 3); k <= Math.min(map.width - 1, x + 3); k++) least = Math.min(least, raw[j * map.width + k]!)
        still[y * map.width + x] = least
      }
    }
    return still
  })
  return { reference, map, look, shots: shots.map((_, i) => ({ from: moves[i]!, light: lights[i]!, still: stills[i]! })) }
}

const FINE = 4096
/** What to multiply a stored value by to get its light, filed by the value's square root. */
const tableFor = (look: number[], light: number): Float32Array =>
  Float32Array.from({ length: FINE + 1 }, (_, i) => 2 ** lookAt(look, (i / FINE) ** 2) / light)

/**
 * Finds how much light each photo let in, and what the camera did to tones before
 * storing them. The same spot has to come out equally bright in every photo, and
 * that is enough to solve for both at once.
 */
function measureLight(shots: Shot[], carried: Float32Array[], order: number[]): { look: number[]; stops: number[] } {
  const size = KNOTS + shots.length
  type Sample = [here: number, there: number, a: number, b: number, weight: number]
  const samples: Sample[] = []
  const rough: number[] = shots.map(() => 0)
  const sure = (v: number): number => Math.min(smooth(0.003, 0.03, v), 1 - smooth(0.6, 0.85, v))
  for (let gap = 1; gap <= 2; gap++) {
    for (let position = 0; position + gap < order.length; position++) {
      const [here, there] = [order[position]!, order[position + gap]!]
      const [p, q] = [carried[here]!, carried[there]!]
      const found: Sample[] = []
      const stride = 3 * Math.max(1, Math.round(p.length / 3 / 12000))
      for (let i = 0; i < p.length; i += stride) {
        for (let c = 0; c < 3; c++) {
          const weight = Math.min(sure(p[i + c]!), sure(q[i + c]!))
          if (weight > 0.02) found.push([here, there, p[i + c]!, q[i + c]!, weight])
        }
      }
      if (gap === 1) {
        if (found.length < 60) throw new Error('The photos are too far apart in brightness to compare. Add one in between.')
        rough[there] = rough[here]! + middle(found.map(([, , a, b]) => Math.log2(b / a)))
      }
      for (const sample of found) samples.push(sample)
    }
  }
  // The camera's own numbers settle what the pictures alone leave open, unless they are plainly wrong.
  const told = shots.map(({ stops }) => stops ?? null)
  const first = order[0]!
  const believable = told.every((stop, i) => stop !== null && Math.abs(stop - told[first]! - (rough[i]! - rough[first]!)) < 0.35 * Math.abs(rough[i]! - rough[first]!) + 0.7)
  const stops = rough.slice()
  const answer = new Array<number>(size).fill(0)
  stops.forEach((stop, i) => (answer[KNOTS + i] = stop))
  const allRaw = shots.every(({ raw }) => raw)

  for (let round = 0; round < 8; round++) {
    const rows = Array.from({ length: size }, () => new Array<number>(size).fill(0))
    const right = new Array<number>(size).fill(0)
    const add = (parts: [number, number][], goal: number, weight: number): void => {
      for (const [i, x] of parts) {
        right[i]! += weight * x * goal
        for (const [j, y] of parts) rows[i]![j]! += weight * x * y
      }
    }
    for (const [here, there, a, b, weight] of samples) {
      const [ka, kb] = [knotOf(a), knotOf(b)]
      const [la, lb] = [Math.min(KNOTS - 2, Math.floor(ka)), Math.min(KNOTS - 2, Math.floor(kb))]
      const parts: [number, number][] = [[la, 1 - ka + la], [la + 1, ka - la], [lb, -(1 - kb + lb)], [lb + 1, -(kb - lb)], [KNOTS + here, -1], [KNOTS + there, 1]]
      const goal = Math.log2(b / a)
      const error = parts.reduce((sum, [i, x]) => sum + x * answer[i]!, 0) - goal
      // Things that moved disagree wildly, so they soon stop counting.
      add(parts, goal, weight / (1 + (error / 0.15) ** 2) ** 2)
    }
    const n = samples.length
    for (let k = 0; k < KNOTS; k++) {
      add([[k, 1]], 0, allRaw ? n * 100 : n * 1e-4)
      if (k > 0 && k < KNOTS - 1) add([[k - 1, 1], [k, -2], [k + 1, 1]], 0, n * 0.02)
    }
    for (let i = 0; i < shots.length; i++) add([[KNOTS + i, 1]], believable ? told[i]! - told[first]! : rough[i]!, believable ? (allRaw ? n * 1e-3 : n) : n * 1e-5)
    const next = solve(rows, right)
    if (!next) break
    next.forEach((value, i) => (answer[i] = value))
  }
  return { look: answer.slice(0, KNOTS), stops: answer.slice(KNOTS) }
}

/**
 * The merged light is flatter than the photos, because the camera's finished look
 * is gone. This brings back the look of the middle photo, for tones it could hold.
 */
function finisher(look: number[]): ((light: number) => number) | null {
  if (look.every((v) => Math.abs(v) < 0.02)) return null
  const KNEE = 0.7
  const lights: number[] = []
  const values: number[] = []
  for (let i = 0; i <= 600; i++) {
    const v = KNEE * (i / 600) ** 2
    values.push(v)
    lights.push(Math.max((lights.at(-1) ?? -1) + 1e-9, v * 2 ** lookAt(look, v)))
  }
  const most = lights.at(-1)!
  let at = 0
  const table = Float32Array.from({ length: FINE + 1 }, (_, i) => {
    const light = most * (i / FINE) ** 2
    while (at < 599 && lights[at + 1]! < light) at++
    const share = Math.min(1, Math.max(0, (light - lights[at]!) / (lights[at + 1]! - lights[at]!)))
    return Math.sqrt(values[at]! + (values[at + 1]! - values[at]!) * share)
  })
  return (light) => {
    if (light >= most) return (light / most) * KNEE
    const place = Math.sqrt(light / most) * FINE
    const low = Math.min(FINE - 1, place | 0)
    return (table[low]! + (table[low + 1]! - table[low]!) * (place - low)) ** 2
  }
}

/** Merges at full size, or smaller for the preview. Returns light, as 16-bit decimals. */
export function mergeHdr(plan: HdrPlan, pictures: Deep[], shrink: number, removeMovement: boolean, say: (text: string, done: number) => void): { width: number; height: number; halves: Uint16Array<ArrayBuffer> } {
  const { width, height } = pictures[plan.reference]!
  const halves = new Uint16Array(width * height * 3)
  const color = new Float32Array(3)
  const n = pictures.length
  const tables = plan.shots.map(({ light }) => tableFor(plan.look, light))
  const finish = finisher(plan.look) ?? ((light: number) => light)
  const moves = plan.shots.map(({ from }) => scaleMove(from, shrink))
  const fixed = moves.map((m) => m.every((v, i) => Math.abs(v - IDENTITY[i]!) < 1e-12))
  const { map } = plan
  for (let y = 0; y < height; y++) {
    if (y % 200 === 0) say('Merging', y / height)
    for (let x = 0; x < width; x++) {
      let [r, g, b, total] = [0, 0, 0, 0]
      for (let i = 0; i < n; i++) {
        const { pixels, width: w, height: h } = pictures[i]!
        if (fixed[i]) {
          const at = (y * width + x) * 3
          color[0] = pixels[at]!
          color[1] = pixels[at + 1]!
          color[2] = pixels[at + 2]!
        } else {
          const m = moves[i]!
          const z = m[6]! * x + m[7]! * y + m[8]!
          const u = (m[0]! * x + m[1]! * y + m[2]!) / z
          const v = (m[3]! * x + m[4]! * y + m[5]!) / z
          if (u < 0 || v < 0 || u > w - 1 || v > h - 1) continue
          sampleCubic(pixels, w, h, u, v, color)
        }
        const shot = plan.shots[i]!
        const most = (Math.max(color[0]!, color[1]!, color[2]!) / 65535) ** 2
        let still = 1
        if (removeMovement && i !== plan.reference) {
          const mx = Math.min(map.width - 1.001, Math.max(0, ((x + 0.5) * shrink) / map.shrink - 0.5))
          const my = Math.min(map.height - 1.001, Math.max(0, ((y + 0.5) * shrink) / map.shrink - 0.5))
          const [x0, y0] = [mx | 0, my | 0]
          const at = y0 * map.width + x0
          const [fx, fy] = [mx - x0, my - y0]
          still = (shot.still[at]! * (1 - fx) + shot.still[at + 1]! * fx) * (1 - fy) + (shot.still[at + map.width]! * (1 - fx) + shot.still[at + map.width + 1]! * fx) * fy
        }
        // A photo that let in more light has less noise. Where every photo is
        // white, the tiny second part leaves the choice to the darkest one.
        const weight = (unclipped(most) * shot.light + 1e-5 / shot.light ** 3) * (still + (i === plan.reference ? 0 : 1e-6))
        const table = tables[i]!
        const light = (c: number): number => {
          const value = color[c]! / 65535
          return value * value * table[(value * FINE + 0.5) | 0]!
        }
        r += weight * light(0)
        g += weight * light(1)
        b += weight * light(2)
        total += weight
      }
      const at = (y * width + x) * 3
      halves[at] = toHalf(finish(r / total))
      halves[at + 1] = toHalf(finish(g / total))
      halves[at + 2] = toHalf(finish(b / total))
    }
  }
  return { width, height, halves }
}

