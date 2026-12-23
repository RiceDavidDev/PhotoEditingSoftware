import * as UTIF from 'utif2'
import { readNote, upright, type Deep, type MergeNote } from './deep'
import { readProfile, srgbCurve, type Profile } from './icc'

/** Turns stored values into light, through the file's color profile if it has one. */
export function toDeep(width: number, height: number, samples: ArrayLike<number>, perPixel: number, most: number, profile: Profile | null): Deep {
  const pixels = new Uint16Array(width * height * 3)
  const curves = profile?.curves ?? [srgbCurve, srgbCurve, srgbCurve]
  const tables = curves.map((curve) => Float32Array.from({ length: most + 1 }, (_, i) => Math.max(0, curve(i / most))))
  const [g, b] = perPixel >= 3 ? [1, 2] : [0, 0]
  const m = profile?.matrix
  for (let i = 0; i < width * height; i++) {
    const at = i * perPixel
    const light = [tables[0]![samples[at]!]!, tables[1]![samples[at + g]!]!, tables[2]![samples[at + b]!]!]
    for (let c = 0; c < 3; c++) {
      const value = m ? m[c * 3]! * light[0]! + m[c * 3 + 1]! * light[1]! + m[c * 3 + 2]! * light[2]! : light[c]!
      pixels[i * 3 + c] = Math.round(Math.sqrt(Math.min(1, Math.max(0, value))) * 65535)
    }
  }
  return { width, height, pixels, scale: 1 }
}

export function fromHalf(bits: number): number {
  const exponent = (bits >> 10) & 31
  const fraction = bits & 1023
  const value = exponent === 0 ? fraction * 2 ** -24 : exponent === 31 ? 65504 : (1 + fraction / 1024) * 2 ** (exponent - 15)
  return bits & 0x8000 ? -value : value
}

/** Files that store light directly, as decimals, such as merged HDR photos. */
function fromFloats(width: number, height: number, at: (i: number) => number, perPixel: number): Deep {
  let most = 1
  for (let i = 0; i < width * height * perPixel; i++) {
    const value = at(i)
    if (value > most && Number.isFinite(value) && (perPixel < 4 || i % perPixel < 3)) most = value
  }
  const pixels = new Uint16Array(width * height * 3)
  const [g, b] = perPixel >= 3 ? [1, 2] : [0, 0]
  for (let i = 0; i < width * height; i++) {
    for (const [c, from] of [0, g, b].entries()) {
      const value = at(i * perPixel + from)
      pixels[i * 3 + c] = Math.round(Math.sqrt(Math.min(1, Math.max(0, (Number.isFinite(value) ? value : 0) / most))) * 65535)
    }
  }
  return { width, height, pixels, scale: most }
}

export function decodeTiff(bytes: Uint8Array<ArrayBuffer>): { picture: Deep; note: MergeNote | null } {
  const buffer = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer
  const pages = UTIF.decode(buffer)
  const number = (page: UTIF.IFD, tag: number, otherwise: number): number => Number((page[`t${tag}`] as number[] | undefined)?.[0] ?? otherwise)
  const page = pages.filter((ifd) => ifd['t256']).sort((a, b) => number(b, 256, 0) * number(b, 257, 0) - number(a, 256, 0) * number(a, 257, 0))[0]
  if (!page) throw new Error('This TIFF has no picture in it.')
  const [bits, perPixel, photometric, format, predictor] = [number(page, 258, 1), number(page, 277, 1), number(page, 262, 2), number(page, 339, 1), number(page, 317, 1)]
  if (predictor === 3 || (bits === 32 && predictor === 2)) throw new Error('This TIFF is packed in a way that can’t be read. Saving it without compression helps.')
  const planes = perPixel >= 3 && number(page, 284, 1) === 2 && (bits === 8 || bits === 16) && format !== 3
  if (!planes) UTIF.decodeImage(buffer, page)
  const [width, height] = [number(page, 256, 0), number(page, 257, 0)]
  const data = page.data?.slice() ?? new Uint8Array()
  const count = width * height * perPixel
  const simple = !planes && (photometric === 2 || photometric === 1) && data.length >= (count * bits) / 8
  const note = readNote((page['t270'] as string[] | undefined)?.[0])
  const saved = page['t34675'] as number[] | undefined
  const profile = saved ? readProfile(Uint8Array.from(saved)) : null

  let picture: Deep
  if (simple && format === 3 && bits === 16) {
    const halves = new Uint16Array(data.buffer, 0, count)
    const table = Float32Array.from({ length: 65536 }, (_, i) => fromHalf(i))
    picture = fromFloats(width, height, (i) => table[halves[i]!]!, perPixel)
  } else if (simple && format === 3 && bits === 32) {
    const view = new DataView(data.buffer)
    const little = page['isLE'] as unknown as boolean
    picture = fromFloats(width, height, (i) => view.getFloat32(i * 4, little), perPixel)
  } else if (simple && bits === 16) picture = toDeep(width, height, new Uint16Array(data.buffer, 0, count), perPixel, 65535, profile)
  else if (simple && bits === 8) picture = toDeep(width, height, data, perPixel, 255, profile)
  else if (planes) {
    // Stored as separate pictures, one for each color, so each is opened on its own.
    const size = width * height
    const mixed = bits === 8 ? new Uint8Array(size * 3) : new Uint16Array(size * 3)
    for (let c = 0; c < 3; c++) {
      const plane = { ...page, t258: [bits], t262: [1], t277: [1], t284: [1] } as unknown as UTIF.IFD & Record<string, unknown>
      for (const tag of ['t273', 't279', 't324', 't325']) {
        const all = page[tag] as number[] | undefined
        if (all) plane[tag] = all.slice((all.length / perPixel) * c, (all.length / perPixel) * (c + 1))
      }
      UTIF.decodeImage(buffer, plane)
      const own = plane.data.slice()
      const values = bits === 8 ? own : new Uint16Array(own.buffer, 0, size)
      for (let i = 0; i < size; i++) mixed[i * 3 + c] = values[i]!
    }
    picture = toDeep(width, height, mixed, 3, bits === 8 ? 255 : 65535, profile)
  } else picture = toDeep(width, height, UTIF.toRGBA8(page), 4, 255, null) // black and white, palettes, CMYK
  return { picture: upright(picture, number(page, 274, 1)), note }
}
