import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { defaultSettings } from '@shared/settings'
import { fromSource, toSource, warpFor } from '../../src/lightroom/gpu/geometry'
import { matchLens, opticsFor, type LensData } from '../../src/lightroom/lens/lens'

const data = JSON.parse(readFileSync('src/lightroom/lens/lenses.data.json', 'utf8')) as LensData
const shot = { Make: 'Canon', Model: 'Canon EOS 5D Mark II', LensModel: 'EF24-70mm f/2.8L USM', FocalLength: 28.5, FNumber: 3.5 }

describe('lens correction', () => {
  it('finds lenses however cameras spell them, and never mixes up apertures', () => {
    const find = (LensModel: string) => matchLens(data, { LensModel })?.model
    expect(find('EF24-70mm f/2.8L USM')).toBe('Canon EF 24-70mm f/2.8L USM')
    expect(find('EF24-70mm f/4L IS USM')).toBe('Canon EF 24-70mm f/4L IS USM')
    expect(find('E 16-50mm F3.5-5.6 OSS')).toBe('E PZ 16-50mm f/3.5-5.6 OSS')
    expect(find('iPhone 13 back camera 5.1mm f/1.6')).toBeUndefined()
    expect(matchLens(data, {})).toBeNull()
  })
  it('bends the picture as much as Lensfun itself does', () => {
    const optics = opticsFor(data, matchLens(data, shot)!, shot)!
    const warp = { ...warpFor(600, 400, defaultSettings().geometry, optics), fill: 1 }
    // Where Lensfun's own library sends the top left pixel of a 600 by 400 picture.
    const [x, y] = toSource(warp, 0.5 / 600, 0.5 / 400)
    expect(Math.abs(x * 600 - 0.5 - 2.075)).toBeLessThan(0.15)
    expect(Math.abs(y * 400 - 0.5 - 1.4)).toBeLessThan(0.15)
  })
  it('leaves no empty corners, and can be reversed', () => {
    const optics = opticsFor(data, matchLens(data, shot)!, shot)!
    const warp = warpFor(600, 400, defaultSettings().geometry, optics)
    for (const [u, v] of [[0, 0], [1, 0], [0.5, 1], [0.2, 0.7]] as const) {
      const [x, y] = toSource(warp, u, v)
      expect(Math.min(x, y, 1 - x, 1 - y)).toBeGreaterThanOrEqual(-1e-6)
      const back = fromSource(warp, x, y)
      expect(back[0]).toBeCloseTo(u, 4)
      expect(back[1]).toBeCloseTo(v, 4)
    }
  })
})
