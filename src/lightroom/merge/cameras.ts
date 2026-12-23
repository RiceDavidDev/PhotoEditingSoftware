import type { Deep } from '../image/deep'
import { apply, cross, dot, IDENTITY, invert, multiply, nearestRotation, normalize, rotation, smallestDirection, solve, transpose, type M3, type V3 } from './algebra'
import { agree, findCorners, fitSteadily, makeGray, matchCorners, sharpen, type Pair } from './align'

/**
 * Works out which way the camera pointed for each photo of a panorama. Turning a
 * camera on the spot only slides the view around, so three angles per photo and
 * one zoom for all of them explain where every matching corner should land.
 */
export interface View {
  /** Which of the photos given this is. */
  index: number
  width: number
  height: number
  /** From a direction in the scene to a direction in front of this camera. */
  turn: M3
}
export interface Scene {
  views: View[]
  /** Zoom: the distance to the picture plane, in pixels. */
  focal: number
  /** How much the lens bends straight lines. */
  bend: number
  /** Photos that match none of the others. */
  left: number[]
}

/** Where a pixel would be if the lens didn't bend lines, measured from the center. */
export function unbend(x: number, y: number, width: number, height: number, bend: number): [number, number] {
  const [dx, dy] = [x - (width - 1) / 2, y - (height - 1) / 2]
  const r2 = (4 * (dx * dx + dy * dy)) / (width * width + height * height)
  return [dx * (1 + bend * r2), dy * (1 + bend * r2)]
}
/** The other way around. */
export function rebend(dx: number, dy: number, width: number, height: number, bend: number): [number, number] {
  const unit = 4 / (width * width + height * height)
  let s = 1
  for (let i = 0; i < 4; i++) s = 1 / (1 + bend * unit * (dx * dx + dy * dy) * s * s)
  return [dx * s + (width - 1) / 2, dy * s + (height - 1) / 2]
}

interface Link {
  a: number
  b: number
  m: M3
  pairs: Pair[]
}

export function findScene(pictures: Deep[], focal35: number | null, say: (text: string, done: number) => void): Scene {
  const n = pictures.length
  const total = n + (n * (n - 1)) / 2
  let done = 0
  const looks = pictures.map((picture) => {
    say('Looking for landmarks', done++ / total)
    return findCorners(makeGray(picture, 1600))
  })
  const grays = pictures.map((picture) => makeGray(picture, 3000))
  const links: Link[] = []
  for (let a = 0; a < n; a++) {
    for (let b = a + 1; b < n; b++) {
      say('Matching the photos', done++ / total)
      const found = agree(matchCorners(looks[a]!, looks[b]!), Math.max(4, pictures[a]!.width / 350))
      if (!found) continue
      const close = sharpen(grays[a]!, grays[b]!, found.m, found.kept, 150)
      const pairs = close.length >= 12 ? close : found.kept
      links.push({ a, b, m: (close.length >= 12 && fitSteadily(close)) || found.m, pairs })
    }
  }
  if (links.length === 0) throw new Error('These photos don’t overlap enough to be joined. Neighbors should share about a third of the view.')

  // The largest group of photos that connect to each other, strongest link first.
  let group: number[] = []
  let tree: Link[] = []
  const tried = new Set<number>()
  const strongest = [...links].sort((p, q) => q.pairs.length - p.pairs.length)
  for (let start = 0; start < n; start++) {
    if (tried.has(start)) continue
    const members = new Set([start])
    const used: Link[] = []
    for (;;) {
      const next = strongest.find(({ a, b }) => members.has(a) !== members.has(b))
      if (!next) break
      used.push(next)
      members.add(next.a).add(next.b)
    }
    for (const member of members) tried.add(member)
    if (members.size > group.length) [group, tree] = [[...members], used]
  }
  const inside = links.filter(({ a }) => group.includes(a))
  const diagonal = Math.hypot(pictures[group[0]!]!.width, pictures[group[0]!]!.height)

  say('Working out the camera angles', 0)
  const guesses = focal35 ? [(focal35 / 43.27) * diagonal] : [0.5, 0.7, 1, 1.4, 2, 3, 5, 8].map((zoom) => zoom * diagonal)
  let best: Solution | null = null
  for (const guess of guesses) {
    const solution = settle(pictures, group, tree, inside, guess)
    if (solution && (!best || solution.error < best.error)) best = solution
  }
  if (!best || best.error > diagonal / 150) throw new Error('These photos don’t line up. Panoramas work best when the camera turns on the spot.')
  const turns = straighten(best.turns)
  return {
    focal: best.focal,
    bend: best.bend,
    left: pictures.map((_, i) => i).filter((i) => !group.includes(i)),
    views: group.map((index, k) => ({ index, width: pictures[index]!.width, height: pictures[index]!.height, turn: turns[k]! }))
  }
}

interface Solution {
  turns: M3[]
  focal: number
  bend: number
  /** The typical distance between matching corners, in pixels. */
  error: number
}

function settle(pictures: Deep[], group: number[], tree: Link[], links: Link[], start: number): Solution | null {
  const camera = (index: number, focal: number): M3 => [focal, 0, (pictures[index]!.width - 1) / 2, 0, focal, (pictures[index]!.height - 1) / 2, 0, 0, 1]
  const place = new Map(group.map((index, k) => [index, k]))
  let turns: M3[] = group.map(() => IDENTITY)
  const known = new Set([group[0]!])
  for (const { a, b, m } of tree) {
    const step = nearestRotation(multiply(invert(camera(b, start)), multiply(m, camera(a, start))))
    if (!step.every(Number.isFinite)) return null
    if (known.has(a)) turns[place.get(b)!] = multiply(step, turns[place.get(a)!]!)
    else turns[place.get(a)!] = multiply(transpose(step), turns[place.get(b)!]!)
    known.add(a).add(b)
  }

  const points = links.flatMap(({ a, b, pairs }) => pairs.map((pair) => ({ a: place.get(a)!, b: place.get(b)!, pair })))
  const sizes = group.map((index) => pictures[index]!)
  let [focal, bend] = [start, 0]
  const residual = ({ a, b, pair }: (typeof points)[number], ta: M3, tb: M3, f: number, k: number): [number, number] => {
    const [ax, ay] = unbend(pair[0], pair[1], sizes[a]!.width, sizes[a]!.height, k)
    const [bx, by] = unbend(pair[2], pair[3], sizes[b]!.width, sizes[b]!.height, k)
    // Compare halfway, as directions, so that neither photo is favored.
    const p = normalize(apply(transpose(ta), [ax, ay, f]))
    const q = apply(tb, p)
    if (q[2] < 0.05) return [f, f]
    return [(q[0] / q[2]) * f - bx, (q[1] / q[2]) * f - by]
  }
  const size = group.length * 3 + 2
  let loose = 40
  let damping = 1e-3
  const cost = (all: M3[], f: number, k: number): number =>
    points.reduce((sum, point) => {
      const [x, y] = residual(point, all[point.a]!, all[point.b]!, f, k)
      const r2 = (x * x + y * y) / loose ** 2
      return sum + loose ** 2 * Math.log(1 + r2)
    }, 0) + 1e2 * points.length * k * k + points.length * 1e-3 * loose ** 2 * Math.log(f / start) ** 2
  let now = cost(turns, focal, bend)
  for (let round = 0; round < 60; round++) {
    const rows = Array.from({ length: size }, () => new Array<number>(size).fill(0))
    const right = new Array<number>(size).fill(0)
    for (const point of points) {
      const { a, b } = point
      const [ta, tb] = [turns[a]!, turns[b]!]
      const base = residual(point, ta, tb, focal, bend)
      const weight = 1 / (1 + (base[0] ** 2 + base[1] ** 2) / loose ** 2)
      const slopes: [number, number, number][] = []
      const tiny = 1e-6
      const add = (column: number, moved: [number, number], by: number): void => void slopes.push([column, (moved[0] - base[0]) / by, (moved[1] - base[1]) / by])
      for (let axis = 0; axis < 3; axis++) {
        const nudge = rotation([0, 1, 2].map((k) => (k === axis ? tiny : 0)) as V3)
        add(a * 3 + axis, residual(point, multiply(nudge, ta), tb, focal, bend), tiny)
        add(b * 3 + axis, residual(point, ta, multiply(nudge, tb), focal, bend), tiny)
      }
      add(size - 2, residual(point, ta, tb, focal * (1 + tiny), bend), tiny)
      add(size - 1, residual(point, ta, tb, focal, bend + tiny), tiny)
      for (const [i, ix, iy] of slopes) {
        right[i]! -= weight * (ix * base[0] + iy * base[1])
        for (const [j, jx, jy] of slopes) rows[i]![j]! += weight * (ix * jx + iy * jy)
      }
    }
    rows[size - 1]![size - 1]! += 1e2 * points.length
    right[size - 1]! -= 1e2 * points.length * bend
    const pull = points.length * 1e-3 * loose ** 2
    rows[size - 2]![size - 2]! += pull
    right[size - 2]! -= pull * Math.log(focal / start)
    const change = solve(rows.map((row, i) => row.map((v, j) => (i === j ? v * (1 + damping) + 1e-6 : v))), right)
    if (!change) return null
    const next = turns.map((turn, k) => multiply(rotation(change.slice(k * 3, k * 3 + 3) as V3), turn))
    const nextFocal = focal * Math.exp(Math.min(0.3, Math.max(-0.3, change[size - 2]!)))
    const nextBend = Math.min(0.3, Math.max(-0.3, bend + change[size - 1]!))
    const after = cost(next, nextFocal, nextBend)
    if (after < now) {
      const settled = now - after < 1e-6 * now
      ;[turns, focal, bend, now, damping] = [next, nextFocal, nextBend, after, damping / 5]
      if (settled && loose <= 3) break
      // Trust the matches more loosely at first, then ask for a close fit.
      if (loose > 3) {
        loose = Math.max(3, loose * 0.6)
        now = cost(turns, focal, bend)
      }
    } else {
      damping *= 8
      if (damping > 1e6) break
    }
  }
  const errors = points.map((point) => Math.hypot(...residual(point, turns[point.a]!, turns[point.b]!, focal, bend))).sort((a, b) => a - b)
  return { turns, focal, bend, error: errors[errors.length >> 1]! }
}

/** Turns the whole scene so that the horizon is level and the middle is in front. */
function straighten(turns: M3[]): M3[] {
  const sides = turns.map((turn): V3 => [turn[0]!, turn[1]!, turn[2]!])
  const downs = turns.map((turn): V3 => [turn[3]!, turn[4]!, turn[5]!])
  const aheads = turns.map((turn): V3 => [turn[6]!, turn[7]!, turn[8]!])
  const sum = (list: V3[]): V3 => list.reduce<V3>((s, v) => [s[0] + v[0], s[1] + v[1], s[2] + v[2]], [0, 0, 0])
  const down = normalize(sum(downs))
  // People hold cameras level: "down" is square to every photo's sideways
  // direction. With few photos that leaves room, so lean toward the average.
  const spread = [0, 1, 2].flatMap((i) => [0, 1, 2].map((j) => sides.reduce((s, v) => s + v[i]! * v[j]!, 0) / sides.length - 0.02 * down[i]! * down[j]!))
  let y = smallestDirection(spread)
  if (dot(y, down) < 0) y = [-y[0], -y[1], -y[2]]
  const ahead = sum(aheads)
  let z: V3 = Math.hypot(...ahead) > 0.2 * aheads.length ? ahead : aheads[aheads.length >> 1]!
  const along = dot(z, y)
  z = normalize([z[0] - along * y[0], z[1] - along * y[1], z[2] - along * y[2]])
  const x = cross(y, z)
  const level: M3 = [x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]]
  return turns.map((turn) => multiply(turn, level))
}
