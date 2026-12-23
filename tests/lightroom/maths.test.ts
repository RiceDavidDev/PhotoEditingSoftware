import { describe, expect, it } from 'vitest'
import { defaultSettings, fullSettings, isDefault, lookOnly } from '@shared/settings'
import type { DevelopSettings } from '@shared/types'
import { neutralize } from '../../src/lightroom/develop/auto'
import { resizeCrop } from '../../src/lightroom/develop/CropOverlay'
import { dragTone } from '../../src/lightroom/develop/Histogram'
import { whiteBalanceMatrix, wheelTint } from '../../src/lightroom/gpu/color'
import { bakeCurves, curveFunction, LUT_SIZE } from '../../src/lightroom/gpu/curve'
import { fromSource, mirror, outputSize, outputToSource, toSource, turnCrop, warpFor } from '../../src/lightroom/gpu/geometry'

type Geometry = DevelopSettings['geometry']
const geometry = (change: Partial<Geometry> = {}): Geometry => ({ ...defaultSettings().geometry, ...change })
const at = (g: Geometry, u: number, v: number, w = 300, h = 200): [number, number] => {
  const [a, b, c, d, e, f] = outputToSource(w, h, g) as [number, number, number, number, number, number]
  return [a * u + b * v + c, d * u + e * v + f]
}
const expectPoint = (actual: number[], expected: number[]) => actual.forEach((v, i) => expect(v).toBeCloseTo(expected[i]!, 6))

describe('tone curve', () => {
  it('leaves tones alone by default', () => {
    const table = bakeCurves(defaultSettings().curves)
    for (let i = 0; i < LUT_SIZE; i += 31) expect(table[i * 4]).toBeCloseTo(i / (LUT_SIZE - 1), 5)
  })
  it('passes through every point and never doubles back', () => {
    const points = [{ x: 0, y: 0 }, { x: 0.2, y: 0.05 }, { x: 0.25, y: 0.7 }, { x: 0.8, y: 0.72 }, { x: 1, y: 1 }]
    const curve = curveFunction(points)
    for (const { x, y } of points) expect(curve(x)).toBeCloseTo(y, 6)
    for (let x = 0.001; x <= 1; x += 0.001) expect(curve(x)).toBeGreaterThanOrEqual(curve(x - 0.001) - 1e-9)
  })
})

describe('geometry', () => {
  it('changes nothing by default', () => {
    expectPoint(at(geometry(), 0, 0), [0, 0])
    expectPoint(at(geometry(), 1, 0.25), [1, 0.25])
  })
  it('turns clockwise: the top left comes from the bottom left', () => {
    const turned = geometry({ rotate: 1 })
    expectPoint(at(turned, 0, 0), [0, 1])
    expectPoint(at(turned, 1, 0), [0, 0])
    expect(outputSize(300, 200, turned)).toEqual([200, 300])
  })
  it('keeps a tilted photo free of empty corners', () => {
    for (const straighten of [-45, -7, 3, 45])
      for (const rotate of [0, 1] as const)
        for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const)
          for (const value of at(geometry({ straighten, rotate }), u, v)) {
            expect(value).toBeGreaterThanOrEqual(-1e-9)
            expect(value).toBeLessThanOrEqual(1 + 1e-9)
          }
  })
  const busy = geometry({ rotate: 1, straighten: 8, crop: { x: 0.1, y: 0.2, w: 0.5, h: 0.6 } })
  it('mirrors what is on screen, whatever came before', () => {
    const mirrored = { ...busy, ...mirror(busy) }
    expectPoint(at(mirrored, 0.2, 0.7), at(busy, 0.8, 0.7))
  })
  it('turns what is on screen, crop included', () => {
    const start = { ...busy, straighten: 0 }
    const turned = { ...start, ...turnCrop(start) }
    // A quarter turn clockwise moves (u, v) to (1 - v, u).
    expectPoint(at(turned, 1 - 0.7, 0.2), at(start, 0.2, 0.7))
  })
})

describe('lens and perspective correction', () => {
  const bent = geometry({ rotate: 1, straighten: 5, distortion: 40, vertical: 50, horizontal: -30, crop: { x: 0.1, y: 0.2, w: 0.5, h: 0.6 } })
  it('is exactly off at zero', () => {
    const g = geometry({ rotate: 1, straighten: 5 })
    expectPoint(toSource(warpFor(300, 200, g), 0.2, 0.7), at(g, 0.2, 0.7))
  })
  it('leaves no empty corners', () => {
    for (const distortion of [-100, 100])
      for (const vertical of [-100, 0, 100]) {
        const warp = warpFor(300, 200, geometry({ distortion, vertical, horizontal: 60 }))
        for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1], [0.5, 0], [0, 0.5]] as const)
          for (const value of toSource(warp, u, v)) expect(Math.abs(value - 0.5)).toBeLessThanOrEqual(0.501)
      }
  })
  it('can be undone, which is how masks find their place on screen', () => {
    const warp = warpFor(300, 200, bent)
    expectPoint(fromSource(warp, ...toSource(warp, 0.3, 0.8)), [0.3, 0.8])
  })
  it('stays with the photo when it is turned or mirrored', () => {
    const start = { ...bent, straighten: 0 }
    const before = toSource(warpFor(300, 200, start), 0.2, 0.7)
    expectPoint(toSource(warpFor(300, 200, { ...start, ...turnCrop(start) }), 1 - 0.7, 0.2), before)
    expectPoint(toSource(warpFor(300, 200, { ...start, ...mirror(start) }), 0.8, 0.7), before)
  })
})

describe('saved settings', () => {
  it('fills in sliders that did not exist when the photo was saved', () => {
    const old = JSON.parse(JSON.stringify(defaultSettings()))
    delete old.denoise
    delete old.masks
    delete old.geometry.vertical
    expect(fullSettings(old)).toEqual(defaultSettings())
    expect(isDefault(old)).toBe(true)
  })
  it('copies a look without the crop or masks', () => {
    expect(Object.keys(lookOnly(defaultSettings()))).not.toContain('geometry')
    expect(Object.keys(lookOnly(defaultSettings()))).not.toContain('masks')
  })
})

describe('white balance picker', () => {
  it('turns the picked color gray', () => {
    const { temp, tint } = neutralize([0.5, 0.4, 0.28])
    const m = whiteBalanceMatrix(temp, tint)
    const [r, g, b] = [0, 3, 6].map((i) => m[i]! * 0.5 + m[i + 1]! * 0.4 + m[i + 2]! * 0.28) as [number, number, number]
    expect(r / g).toBeCloseTo(1, 1)
    expect(b / g).toBeCloseTo(1, 1)
    expect(temp).toBeLessThan(0)
  })
})

describe('dragging the histogram', () => {
  it('moves the slider under the pointer and stops at its ends', () => {
    expect(dragTone('shadows', 10, 0.1)).toBe(30)
    expect(dragTone('exposure', 0, -0.1)).toBe(-0.5)
    expect(dragTone('whites', 50, 2)).toBe(100)
    expect(dragTone('exposure', 0, -3)).toBe(-5)
  })
})

describe('crop handles', () => {
  const start = { x: 0.2, y: 0.2, w: 0.5, h: 0.5 }
  it('keeps the opposite corner still', () => {
    const next = resizeCrop(start, 'nw', 0.1, 0.05, null)
    expect(next.x + next.w).toBeCloseTo(0.7)
    expect(next.y + next.h).toBeCloseTo(0.7)
  })
  it('stays inside the photo and keeps its shape', () => {
    const next = resizeCrop(start, 'se', 5, 5, 1.5)
    expect(next.x + next.w).toBeLessThanOrEqual(1 + 1e-9)
    expect(next.y + next.h).toBeLessThanOrEqual(1 + 1e-9)
    expect(next.w / next.h).toBeCloseTo(1.5)
  })
})

describe('color', () => {
  const gray = (temp: number, tint: number) => {
    const m = whiteBalanceMatrix(temp, tint)
    return [0, 3, 6].map((r) => m[r]! + m[r + 1]! + m[r + 2]!) as [number, number, number]
  }
  it('warms and cools', () => {
    expect(gray(50, 0)[0]).toBeGreaterThan(gray(50, 0)[2])
    expect(gray(-50, 0)[0]).toBeLessThan(gray(-50, 0)[2])
  })
  it('adds magenta for positive tint', () => expect(gray(0, 50)[1]).toBeLessThan(gray(0, 50)[0]))
  it('has no jump next to zero', () => gray(0.01, 0).forEach((v) => expect(v).toBeCloseTo(1, 2)))
  it('tints without changing brightness', () => {
    const [r, g, b] = wheelTint(200, 80)
    expect(0.2126 * r + 0.7152 * g + 0.0722 * b).toBeCloseTo(0, 9)
  })
})
