import type { Source } from './decode'
import { srgbCurve } from './icc'

/**
 * How pixels with more than 8 bits are kept: the square root of the light, in 16
 * bits. Square roots give dark tones a fair share of the numbers.
 */
export interface Deep {
  width: number
  height: number
  /** Red, green, blue, red, green, blue and so on. Light is (value / 65535)² × scale. */
  pixels: Uint16Array<ArrayBuffer>
  /** The most light a pixel can hold, where 1 is white. */
  scale: number
}

/** A tag that our own merged photos carry, so that they open like the RAW files they came from. */
export interface MergeNote {
  gain: number
  contrast: number
}
const NOTE = /photo-editing-software gain=([\d.]+) contrast=([\d.]+)/
export const writeNote = ({ gain, contrast }: MergeNote): string => `photo-editing-software gain=${gain.toFixed(5)} contrast=${contrast}`
export function readNote(text: unknown): MergeNote | null {
  const found = typeof text === 'string' ? NOTE.exec(text) : null
  return found && { gain: Number(found[1]), contrast: Number(found[2]) }
}

/** Halves a picture until it fits, by averaging squares of four pixels. */
export function fit(picture: Deep, most: number): Deep {
  let { width, height, pixels } = picture
  while (Math.max(width, height) > most) {
    const [w, h] = [width >> 1, height >> 1]
    const half = new Uint16Array(w * h * 3)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        for (let c = 0; c < 3; c++) {
          const at = (y * 2 * width + x * 2) * 3 + c
          const sum = pixels[at]! ** 2 + pixels[at + 3]! ** 2 + pixels[at + width * 3]! ** 2 + pixels[at + width * 3 + 3]! ** 2
          half[(y * w + x) * 3 + c] = Math.round(Math.sqrt(sum / 4))
        }
      }
    }
    ;[width, height, pixels] = [w, h, half]
  }
  return { ...picture, width, height, pixels }
}

/** Shrinks a picture to exactly fit, when halving would throw away more than needed. */
export function squeeze(picture: Deep, most: number): Deep {
  const { width, height, pixels } = picture
  const ratio = Math.max(width, height) / most
  if (ratio <= 1) return picture
  const [w, h] = [Math.max(1, Math.floor(width / ratio)), Math.max(1, Math.floor(height / ratio))]
  const out = new Uint16Array(w * h * 3)
  const row = new Float64Array(w * 3)
  for (let y = 0; y < h; y++) {
    row.fill(0)
    const [top, bottom] = [y * ratio, Math.min(height, (y + 1) * ratio)]
    for (let j = Math.floor(top); j < bottom; j++) {
      // Pixels on the border count by how much of them is inside.
      const tall = Math.min(bottom, j + 1) - Math.max(top, j)
      for (let x = 0; x < w; x++) {
        const [left, right] = [x * ratio, Math.min(width, (x + 1) * ratio)]
        for (let i = Math.floor(left); i < right; i++) {
          const share = tall * (Math.min(right, i + 1) - Math.max(left, i))
          const from = (j * width + i) * 3
          for (let c = 0; c < 3; c++) row[x * 3 + c]! += share * pixels[from + c]! ** 2
        }
      }
    }
    for (let i = 0; i < row.length; i++) out[y * w * 3 + i] = Math.min(65535, Math.round(Math.sqrt(row[i]! / ratio ** 2)))
  }
  return { ...picture, width: w, height: h, pixels: out }
}

/** Any opened photo in the same form, for merging. Halved until it has at most this many pixels. */
export function asDeep(source: Source, most: number): Deep {
  let picture: Deep
  if (source.kind === 'deep') picture = source
  else if (source.kind === 'raw') {
    const roots = Uint16Array.from({ length: 65536 }, (_, v) => Math.round(Math.sqrt(v / 65535) * 65535))
    picture = { width: source.width, height: source.height, pixels: source.pixels.map((v) => roots[v]!) as Uint16Array<ArrayBuffer>, scale: 1 }
  } else {
    const { width, height, bitmap } = source
    const context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!
    context.drawImage(bitmap, 0, 0)
    bitmap.close()
    const { data } = context.getImageData(0, 0, width, height)
    const roots = Uint16Array.from({ length: 256 }, (_, v) => Math.round(Math.sqrt(srgbCurve(v / 255)) * 65535))
    const pixels = new Uint16Array(width * height * 3)
    for (let i = 0; i < width * height; i++) for (let c = 0; c < 3; c++) pixels[i * 3 + c] = roots[data[i * 4 + c]!]!
    picture = { width, height, pixels, scale: 1 }
  }
  const { width, height, pixels, scale } = picture
  let long = Math.max(width, height)
  for (let area = width * height; area > most; area /= 4) long /= 2
  return fit({ width, height, pixels, scale }, long)
}

/** Turns a picture the right way up, from its EXIF orientation number. */
export function upright(picture: Deep, orientation: number): Deep {
  if (!(orientation >= 2 && orientation <= 8)) return picture
  const { width, height, pixels } = picture
  const [w, h] = orientation > 4 ? [height, width] : [width, height]
  const out = new Uint16Array(pixels.length)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [fromX, fromY] = (
        {
          2: [width - 1 - x, y],
          3: [width - 1 - x, height - 1 - y],
          4: [x, height - 1 - y],
          5: [y, x],
          6: [y, height - 1 - x],
          7: [width - 1 - y, height - 1 - x],
          8: [width - 1 - y, x]
        } as Record<number, [number, number]>
      )[orientation]!
      const from = (fromY * width + fromX) * 3
      const to = (y * w + x) * 3
      out[to] = pixels[from]!
      out[to + 1] = pixels[from + 1]!
      out[to + 2] = pixels[from + 2]!
    }
  }
  return { ...picture, width: w, height: h, pixels: out }
}
