import { describe, expect, it } from 'vitest'
import { fit, readNote, squeeze, upright, writeNote, type Deep } from '../../src/lightroom/image/deep'
import { readProfile } from '../../src/lightroom/image/icc'
import { buildTiff } from '../../src/lightroom/image/metadata'
import { decodeTiff, fromHalf } from '../../src/lightroom/image/tiff'
import { toHalf } from '../../src/lightroom/merge/half'
import { mergeHdr, planHdr } from '../../src/lightroom/merge/hdr'
import { findScene } from '../../src/lightroom/merge/cameras'
import { drawPanorama, largestFull, planPanorama } from '../../src/lightroom/merge/panorama'

/** A busy made-up scene: smooth bumps with sharp-edged tiles, the same at any point asked for. */
function scene(x: number, y: number): number {
  const tile = (size: number, salt: number): number => {
    const n = Math.sin(Math.floor(x / size) * 127.1 + Math.floor(y / size) * 311.7 + salt) * 43758.5453
    return n - Math.floor(n)
  }
  return 0.05 + 0.5 * tile(37, 1) + 0.25 * tile(13, 2) + 0.1 * (1 + Math.sin(x / 50) * Math.cos(y / 41))
}
function picture(width: number, height: number, light: (x: number, y: number) => number): Deep {
  const pixels = new Uint16Array(width * height * 3)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0
      for (const dx of [-0.25, 0.25]) for (const dy of [-0.25, 0.25]) sum += light(x + dx, y + dy) / 4
      pixels.fill(Math.round(Math.sqrt(Math.min(1, Math.max(0, sum))) * 65535), (y * width + x) * 3, (y * width + x) * 3 + 3)
    }
  }
  return { width, height, pixels, scale: 1 }
}
const quiet = (): void => {}

describe('merged files', () => {
  it('stores light far above white in 16 bits', () => {
    for (const value of [0, 0.0001, 0.18, 1, 7.3, 900]) expect(fromHalf(toHalf(value))).toBeCloseTo(value, value > 100 ? 0 : 2)
    expect(fromHalf(toHalf(0.0001))).toBeCloseTo(0.0001, 6)
  })
  it('writes a TIFF that opens again with the same light and notes', async () => {
    const halves = Uint16Array.from({ length: 5 * 4 * 3 }, (_, i) => toHalf(i / 10))
    const strips: Uint8Array[] = []
    for (const rows of [halves.slice(0, 45), halves.slice(45)]) {
      strips.push(new Uint8Array(await new Response(new Blob([rows]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer()))
    }
    const bytes = buildTiff({ Make: 'Test', ISO: 100 }, 5, 4, 3, strips, writeNote({ gain: 1.5, contrast: 0.4 }))
    const opened = decodeTiff(bytes)
    expect(opened.note).toEqual({ gain: 1.5, contrast: 0.4 })
    expect([opened.picture.width, opened.picture.height]).toEqual([5, 4])
    expect((opened.picture.pixels[59]! / 65535) ** 2 * opened.picture.scale).toBeCloseTo(5.9, 2)
    expect((opened.picture.pixels[20]! / 65535) ** 2 * opened.picture.scale).toBeCloseTo(2, 2)
  })
  it('only trusts its own notes, and ignores damaged color profiles', () => {
    expect(readNote('A day at the beach')).toBeNull()
    expect(readProfile(new Uint8Array(40))).toBeNull()
  })
  it('turns and halves pictures', () => {
    const wide = picture(4, 2, (x) => x / 4)
    const tall = upright(wide, 6)
    expect([tall.width, tall.height]).toEqual([2, 4])
    expect(tall.pixels[0]).toBe(wide.pixels[4 * 3])
    expect(fit(wide, 2).width).toBe(2)
    const even = squeeze({ width: 10, height: 5, pixels: new Uint16Array(150).fill(30000), scale: 1 }, 7)
    expect([even.width, even.height, even.pixels[0], even.pixels.at(-1)]).toEqual([7, 3, 30000, 30000])
  })
})

describe('HDR', () => {
  const [w, h] = [600, 420]
  // From deep shadow on the left to four times white on the right.
  const truth = (x: number, y: number): number => scene(x, y) * 2 ** ((x / w) * 6 - 3)
  const shot = (light: number, shift: number): Deep => picture(w, h, (x, y) => truth(x + shift, y) * light)

  it('lines up shifted photos and recovers light that one photo loses', () => {
    const pictures = [shot(1, 0), shot(0.125, 4), shot(8, -5)]
    const plan = planHdr(pictures.map((p) => ({ picture: p, raw: true })), quiet)
    expect(plan.reference).toBe(0)
    expect(plan.shots.map(({ light }) => light)[1]).toBeCloseTo(0.125, 2)
    expect(plan.shots[1]!.from[2]).toBeCloseTo(-4, 0)
    const { halves } = mergeHdr(plan, pictures, 1, true, quiet)
    let off = 0
    let count = 0
    for (let y = 20; y < h - 20; y += 3) {
      for (let x = 20; x < w - 20; x += 3) {
        off += Math.abs(Math.log2(fromHalf(halves[(y * w + x) * 3]!) / truth(x, y)))
        count++
      }
    }
    expect(off / count).toBeLessThan(0.08)
  }, 30000)
  it('refuses photos of different things', () => {
    const other = picture(w, h, (x, y) => scene(y * 1.7 + 900, x * 0.6 + 77))
    expect(() => planHdr([{ picture: shot(1, 0), raw: true }, { picture: other, raw: true }], quiet)).toThrow(/same view/)
  }, 30000)
})

describe('panorama', () => {
  const [w, h, focal] = [640, 460, 620]
  const view = (degrees: number): Deep => {
    const turn = (degrees * Math.PI) / 180
    return picture(w, h, (x, y) => {
      const [dx, dy] = [x - (w - 1) / 2, y - (h - 1) / 2]
      const around = turn + Math.atan2(dx, focal)
      return scene(around * focal + 2000, (dy / Math.hypot(dx, focal)) * focal + 1000)
    })
  }
  it('finds the camera angles and joins the views into one', () => {
    const pictures = [view(-24), view(0), view(24)]
    const found = findScene(pictures, null, quiet)
    expect(found.left).toEqual([])
    expect(found.focal / focal).toBeCloseTo(1, 1)
    const yaw = found.views.map(({ turn }) => (Math.atan2(turn[6]!, turn[8]!) * 180) / Math.PI).sort((a, b) => a - b)
    expect(yaw[2]! - yaw[0]!).toBeCloseTo(48, 0)
    const layout = planPanorama(found, pictures, 'cylinder', quiet)
    const joined = drawPanorama(found, layout, pictures, true, quiet)
    expect(joined.width).toBeGreaterThan(w * 1.7)
    // No holes once the edges are cropped off.
    expect(joined.halves.every((value) => value > 0)).toBe(true)
  }, 60000)
  it('says so when photos do not overlap', () => {
    expect(() => findScene([view(-60), view(60)], null, quiet)).toThrow(/overlap/)
  }, 30000)
  it('finds the largest full rectangle', () => {
    expect(largestFull(Uint8Array.from([0, 1, 1, 0, 1, 1, 1, 1, 1]), 3, 3)).toEqual([1, 0, 2, 3])
  })
})
