import { describe, expect, it } from 'vitest'
import { distanceTo, findSource, outline, pairs, thin, type Point } from '../../src/lightroom/gpu/paths'

const shape: Point = [1.6, 1.2]

describe('painted paths', () => {
  it('measures distance to the nearest part of a stroke', () => {
    const path: Point[] = [[0.2, 0.5], [0.8, 0.5]]
    expect(distanceTo(path, [0.5, 0.6], shape)).toBeCloseTo(0.12)
    expect(distanceTo(path, [0.1, 0.5], shape)).toBeCloseTo(0.16)
  })
  it('keeps both ends when it thins a long stroke', () => {
    const long = pairs(Array.from({ length: 1000 }, (_, i) => i))
    expect(thin(long)).toHaveLength(64)
    expect(thin(long)[0]).toEqual(long[0])
    expect(thin(long).at(-1)).toEqual(long.at(-1))
  })
  it('puts outline points outside the stroke, never across it', () => {
    const path: Point[] = [[0.4, 0.5], [0.45, 0.5], [0.5, 0.5]]
    const points = outline(path, 0.05, shape)
    expect(points.length).toBeGreaterThan(8)
    // Including the straight sides, not only the round ends.
    expect(points.some(([x]) => x > 0.42 && x < 0.48)).toBe(true)
    for (const point of points) expect(distanceTo(path, point, shape)).toBeGreaterThan(0.05)
  })
})

describe('choosing a clean area', () => {
  // Left half dark, right half light, with a second blemish close to the first.
  const size = 100
  const pixels = new Float32Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const blemish = Math.hypot(x - 60, y - 50) < 4 || Math.hypot(x - 72, y - 50) < 4
      pixels.fill(blemish ? 0 : x < 50 ? 0.1 : 0.6, (y * size + x) * 4, (y * size + x) * 4 + 4)
    }
  }
  const patch = { pixels, width: size, height: size, left: 0, top: 0, right: 1, bottom: 1 }
  it('stays on the same surface and avoids other blemishes', () => {
    const [dx, dy] = findSource([[0.6, 0.5]], 0.05, [1, 1], patch)
    expect(0.6 + dx).toBeGreaterThan(0.55)
    expect(Math.hypot(0.6 + dx - 0.72, dy)).toBeGreaterThan(0.08)
  })
  it('stays inside the photo near a corner', () => {
    const [dx, dy] = findSource([[0.95, 0.05]], 0.04, [1, 1], patch)
    expect(0.95 + dx).toBeLessThan(0.97)
    expect(0.05 + dy).toBeGreaterThan(0.03)
  })
})
