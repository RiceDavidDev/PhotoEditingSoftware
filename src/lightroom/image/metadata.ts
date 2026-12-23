import exifr from 'exifr'
import type { ShotInfo } from './decode'
import type { ExportFormat } from './render'

/** What an exported file remembers about the photo it came from. */
export type Keep = 'all' | 'no-location' | 'none'

const NOTE = 'photo-editing-software'

type Kind = 'text' | 'short' | 'long' | 'fraction' | 'signed' | 'utf16' | 'byte'
type Tag = [id: number, name: string, kind: Kind]

/**
 * EXIF is a small table: each row has a number that says what it is, a type, and
 * a value. These are the rows worth keeping, in the order the format requires.
 */
const MAIN: Tag[] = [
  [270, 'ImageDescription', 'text'],
  [271, 'Make', 'text'],
  [272, 'Model', 'text'],
  [274, 'Orientation', 'short'],
  [305, 'Software', 'text'],
  [306, 'ModifyDate', 'text'],
  [315, 'Artist', 'text'],
  [33432, 'Copyright', 'text'],
  [34665, 'ExifTable', 'long'],
  [34853, 'GpsTable', 'long'],
  [40094, 'XPKeywords', 'utf16']
]
const SHOT: Tag[] = [
  [33434, 'ExposureTime', 'fraction'],
  [33437, 'FNumber', 'fraction'],
  [34850, 'ExposureProgram', 'short'],
  [34855, 'ISO', 'short'],
  [36867, 'DateTimeOriginal', 'text'],
  [36868, 'CreateDate', 'text'],
  [36881, 'OffsetTimeOriginal', 'text'],
  [37380, 'ExposureCompensation', 'signed'],
  [37383, 'MeteringMode', 'short'],
  [37385, 'Flash', 'short'],
  [37386, 'FocalLength', 'fraction'],
  [40961, 'ColorSpace', 'short'],
  [40962, 'ExifImageWidth', 'long'],
  [40963, 'ExifImageHeight', 'long'],
  [41987, 'WhiteBalance', 'short'],
  [41989, 'FocalLengthIn35mmFormat', 'short'],
  [42035, 'LensMake', 'text'],
  [42036, 'LensModel', 'text']
]
const GPS: Tag[] = [
  [1, 'GPSLatitudeRef', 'text'],
  [2, 'GPSLatitude', 'fraction'],
  [3, 'GPSLongitudeRef', 'text'],
  [4, 'GPSLongitude', 'fraction'],
  [5, 'GPSAltitudeRef', 'byte'],
  [6, 'GPSAltitude', 'fraction'],
  [29, 'GPSDateStamp', 'text']
]
export type Details = Record<string, unknown>

/** Reads the camera details of a photo. "info" fills in for RAW files that only the decoder understands. */
export async function readDetails(bytes: Uint8Array, info: ShotInfo = {}): Promise<Details> {
  const found: Details =
    (await exifr
      .parse(bytes, { tiff: true, exif: true, gps: true, translateValues: false, reviveValues: false, sanitize: true, mergeOutput: true })
      .catch(() => undefined)) ?? {}
  // Our own merged photos keep notes for us where a description would go.
  if (String(found['ImageDescription']).startsWith(NOTE)) delete found['ImageDescription']
  return {
    Model: info.camera,
    ISO: info.iso,
    ExposureTime: info.shutter,
    FNumber: info.aperture,
    FocalLength: info.focalLength,
    LensModel: info.lens,
    ...Object.fromEntries(Object.entries(found).filter(([, value]) => value !== undefined))
  }
}

/** A decimal as a pair of whole numbers, which is how EXIF stores 1/250 or 2.8. */
export function fraction(value: number): [number, number] {
  if (value > 0 && value < 0.35) {
    const under = 1 / value
    if (Math.abs(under - Math.round(under)) < 0.02 * under) return [1, Math.round(under)]
  }
  const scale = Math.abs(value) > 4000 ? 100 : 10000
  return [Math.round(value * scale), scale]
}

const SIZES = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 10: 8 } as const

function encodeValue(kind: Kind, value: unknown): { type: keyof typeof SIZES; count: number; bytes: Uint8Array } | null {
  if (kind === 'text' || kind === 'utf16') {
    const text = String(value).replace(/\0+$/, '')
    if (!text) return null
    if (kind === 'text') {
      const bytes = new TextEncoder().encode(`${text}\0`)
      return { type: 2, count: bytes.length, bytes }
    }
    const wide = Uint16Array.from([...`${text}\0`].flatMap((letter) => Array.from({ length: letter.length }, (_, i) => letter.charCodeAt(i))))
    return { type: 1, count: wide.byteLength, bytes: new Uint8Array(wide.buffer) }
  }
  const list = typeof value === 'number' ? [value] : value instanceof Uint8Array || Array.isArray(value) ? [...value].map(Number) : []
  if (list.length === 0 || !list.every(Number.isFinite)) return null
  if (kind === 'byte') return { type: 1, count: list.length, bytes: Uint8Array.from(list) }
  const type = { short: 3, long: 4, fraction: 5, signed: 10 }[kind] as 3 | 4 | 5 | 10
  const bytes = new Uint8Array(list.length * SIZES[type])
  const view = new DataView(bytes.buffer)
  list.forEach((number, i) => {
    if (type === 3) view.setUint16(i * 2, Math.min(65535, Math.max(0, number)), true)
    else if (type === 4) view.setUint32(i * 4, number, true)
    else {
      const [top, bottom] = fraction(number)
      view.setInt32(i * 8, top, true)
      view.setInt32(i * 8 + 4, bottom, true)
    }
  })
  return { type, count: list.length, bytes }
}

/** Lays out one table: the rows, then any values too long to fit in a row. */
function table(tags: Tag[], details: Details, offset: number): Uint8Array {
  const rows = tags.flatMap(([id, name, kind]) => {
    const encoded = details[name] === undefined ? null : encodeValue(kind, details[name])
    return encoded ? [{ id, ...encoded }] : []
  })
  const start = 2 + rows.length * 12 + 4
  const size = start + rows.reduce((sum, { bytes }) => sum + (bytes.length > 4 ? bytes.length + (bytes.length % 2) : 0), 0)
  const out = new Uint8Array(size)
  const view = new DataView(out.buffer)
  view.setUint16(0, rows.length, true)
  let free = start
  rows.forEach(({ id, type, count, bytes }, i) => {
    const at = 2 + i * 12
    view.setUint16(at, id, true)
    view.setUint16(at + 2, type, true)
    view.setUint32(at + 4, count, true)
    if (bytes.length <= 4) out.set(bytes, at + 8)
    else {
      view.setUint32(at + 8, offset + free, true)
      out.set(bytes, free)
      free += bytes.length + (bytes.length % 2)
    }
  })
  return out
}

/** Builds the EXIF block for a finished photo. */
export function buildExif(details: Details, keep: Exclude<Keep, 'none'>, width: number, height: number, keywords: string[] = []): Uint8Array {
  const all: Details = {
    ...details,
    // The pixels are already turned the right way up, in sRGB.
    Orientation: 1,
    ColorSpace: 1,
    ExifImageWidth: width,
    ExifImageHeight: height,
    Software: 'Photo Editing Software',
    XPKeywords: keywords.length ? keywords.join(';') : undefined
  }
  const located = keep === 'all' && details['GPSLatitude'] !== undefined
  // The tables point at each other, so measure the first before placing the rest.
  const place = (shot: number, gps: number): Uint8Array => table(MAIN, { ...all, ExifTable: shot, GpsTable: located ? gps : undefined }, 8)
  const first = 8 + place(0, 0).length
  const shot = table(SHOT, all, first)
  const second = first + shot.length
  const gps = located ? table(GPS, all, second) : new Uint8Array()
  const out = new Uint8Array(second + gps.length)
  out.set([0x49, 0x49, 42, 0, 8, 0, 0, 0])
  out.set(place(first, second), 8)
  out.set(shot, first)
  out.set(gps, second)
  return out
}

const TIFF: Tag[] = [
  [256, 'Width', 'long'],
  [257, 'Height', 'long'],
  [258, 'BitsPerSample', 'short'],
  [259, 'Compression', 'short'],
  [262, 'Photometric', 'short'],
  [273, 'StripOffsets', 'long'],
  [277, 'SamplesPerPixel', 'short'],
  [278, 'RowsPerStrip', 'long'],
  [279, 'StripByteCounts', 'long'],
  [284, 'PlanarConfiguration', 'short'],
  [339, 'SampleFormat', 'short']
]
/**
 * Builds a TIFF of 16-bit decimal numbers, which can go far above white. "strips"
 * are bands of rows, already compressed.
 */
export function buildTiff(details: Details, width: number, height: number, rows: number, strips: Uint8Array[], note: string): Uint8Array<ArrayBuffer> {
  const tags = [...MAIN, ...TIFF].sort((a, b) => a[0] - b[0])
  const located = details['GPSLatitude'] !== undefined
  const place = (shot: number, gps: number, first: number): Uint8Array => {
    let at = first
    return table(
      tags,
      {
        ...details,
        ImageDescription: note,
        Software: 'Photo Editing Software',
        Orientation: 1,
        Width: width,
        Height: height,
        BitsPerSample: [16, 16, 16],
        Compression: 8,
        Photometric: 2,
        StripOffsets: strips.map((strip) => (at += strip.length + (strip.length % 2)) - strip.length - (strip.length % 2)),
        SamplesPerPixel: 3,
        RowsPerStrip: rows,
        StripByteCounts: strips.map((strip) => strip.length),
        PlanarConfiguration: 1,
        SampleFormat: [3, 3, 3],
        ExifTable: shot,
        GpsTable: located ? gps : undefined
      },
      8
    )
  }
  const shotAt = 8 + place(0, 0, 0).length
  const shot = table(SHOT, { ...details, ColorSpace: undefined, ExifImageWidth: width, ExifImageHeight: height }, shotAt)
  const gpsAt = shotAt + shot.length
  const gps = located ? table(GPS, details, gpsAt) : new Uint8Array()
  const first = gpsAt + gps.length + (gps.length % 2)
  const header = new Uint8Array(first)
  header.set([0x49, 0x49, 42, 0, 8, 0, 0, 0])
  header.set(place(shotAt, gpsAt, first), 8)
  header.set(shot, shotAt)
  header.set(gps, gpsAt)
  return join(header, ...strips.flatMap((strip) => (strip.length % 2 ? [strip, new Uint8Array(1)] : [strip])))
}

const join = (...parts: Uint8Array[]): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}
const ascii = (text: string): Uint8Array => new TextEncoder().encode(text)

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c
})
function pngChunk(name: string, data: Uint8Array): Uint8Array {
  const chunk = join(new Uint8Array(4), ascii(name), data, new Uint8Array(4))
  let crc = 0xffffffff
  for (let i = 4; i < chunk.length - 4; i++) crc = CRC[(crc ^ chunk[i]!) & 255]! ^ (crc >>> 8)
  const view = new DataView(chunk.buffer)
  view.setUint32(0, data.length)
  view.setUint32(chunk.length - 4, ~crc >>> 0)
  return chunk
}

/** Puts an EXIF block into a finished JPEG, PNG or WebP. */
export function embedExif(image: Uint8Array<ArrayBuffer>, format: ExportFormat, exif: Uint8Array, width: number, height: number): Uint8Array<ArrayBuffer> {
  if (format === 'image/jpeg') {
    const size = exif.length + 8
    // Right after the two bytes that start every JPEG.
    return join(image.subarray(0, 2), Uint8Array.of(0xff, 0xe1, size >> 8, size & 255), ascii('Exif\0\0'), exif, image.subarray(2))
  }
  if (format === 'image/png') {
    const afterHeader = 8 + 25
    return join(image.subarray(0, afterHeader), pngChunk('eXIf', exif), image.subarray(afterHeader))
  }
  const chunk = (name: string, data: Uint8Array): Uint8Array => {
    const size = new Uint8Array(4)
    new DataView(size.buffer).setUint32(0, data.length, true)
    return join(ascii(name), size, data, new Uint8Array(data.length % 2))
  }
  // A plain WebP has no room for details, so it needs the "extended" header.
  const body = image.subarray(12)
  const kind = String.fromCharCode(...body.subarray(0, 4))
  let extended = body
  if (kind === 'VP8X') {
    extended = body.slice()
    extended[8]! |= 8
  } else {
    const header = new Uint8Array(10)
    header[0] = 8 // "this file has EXIF"
    const [w, h] = [width - 1, height - 1]
    header.set([w & 255, (w >> 8) & 255, w >> 16, h & 255, (h >> 8) & 255, h >> 16], 4)
    extended = join(chunk('VP8X', header), body)
  }
  const content = join(ascii('WEBP'), extended, chunk('EXIF', exif))
  return join(chunk('RIFF', content))
}
