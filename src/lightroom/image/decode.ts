import exifr from 'exifr'
import LibRaw from 'libraw-wasm'
import { extensionOf, HEIC_EXTENSIONS, IMAGE_EXTENSIONS, TIFF_EXTENSIONS } from '@shared/formats'
import type { Photo } from '@shared/types'
import { loadLenses } from '../lens/data'
import { opticsOf, type Lens, type OpticsOf } from '../lens/lens'
import type { Deep, MergeNote } from './deep'
import type { FileReply, FileRequest } from './files.worker'
import { readDetails, type Details } from './metadata'

/**
 * A decoded photo, before any edits.
 * - bitmap: an ordinary 8-bit image (JPEG, PNG and so on).
 * - raw: 16-bit linear light, RGB, straight from the sensor data.
 * - deep: TIFF, HEIC and merged photos. See deep.ts.
 */
export type Source =
  | { kind: 'bitmap'; width: number; height: number; bitmap: ImageBitmap }
  | { kind: 'raw'; width: number; height: number; pixels: Uint16Array; baseGain: number }
  | ({ kind: 'deep' } & Deep & MergeNote)

/** Shooting details, shown beside the photo. Anything the file lacks is left out. */
export interface ShotInfo {
  camera?: string
  iso?: number
  shutter?: number
  aperture?: number
  focalLength?: number
  lens?: string
}

export interface Decoded {
  source: Source
  info: ShotInfo
  /** Every camera detail the file holds, for exports. */
  details: Details
  /** The lens it was taken with, if known, and how to correct for it. */
  lens: Lens | null
  optics: OpticsOf
}

const LINEAR_SETTINGS = {
  outputBps: 16,
  gamm: [1, 1] as [number, number], // no gamma: numbers stay proportional to light
  noAutoBright: true,
  useCameraWb: true,
  outputColor: 1, // sRGB primaries
  userQual: 3 // AHD demosaic
}

async function thumbnailBitmap(raw: LibRaw): Promise<ImageBitmap | null> {
  try {
    const thumb = await raw.thumbnailData()
    if (!thumb || thumb.format !== 'jpeg') return null
    return await createImageBitmap(new Blob([new Uint8Array(thumb.data)]))
  } catch {
    return null
  }
}

/** The brightness that three quarters of the samples stay below. */
function upperBrightness(count: number, luminanceAt: (index: number) => number): number {
  const values = Float32Array.from({ length: count }, (_, i) => luminanceAt(i)).sort()
  return values[Math.floor(count * 0.75)]! + 1e-3
}

const toLinear = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)

/**
 * RAW data looks dark because cameras leave headroom for highlights. Matching
 * the brightness of the camera's own preview gives a natural starting point.
 */
function baseGainFrom(preview: ImageBitmap | null, pixels: Uint16Array): number {
  if (!preview) return 2
  const canvas = new OffscreenCanvas(64, 64)
  const context = canvas.getContext('2d')!
  context.drawImage(preview, 0, 0, 64, 64)
  const small = context.getImageData(0, 0, 64, 64).data
  const target = upperBrightness(64 * 64, (i) =>
    0.2126 * toLinear(small[i * 4]! / 255) + 0.7152 * toLinear(small[i * 4 + 1]! / 255) + 0.0722 * toLinear(small[i * 4 + 2]! / 255)
  )
  const samples = 20000
  const step = Math.max(1, Math.floor(pixels.length / 3 / samples))
  const actual = upperBrightness(Math.min(samples, Math.floor(pixels.length / 3 / step)), (i) => {
    const p = i * step * 3
    return (0.2126 * pixels[p]! + 0.7152 * pixels[p + 1]! + 0.0722 * pixels[p + 2]!) / 65535
  })
  return Math.min(6, Math.max(1, target / actual))
}

async function decodeRaw(bytes: Uint8Array<ArrayBuffer>, halfSize: boolean): Promise<Omit<Decoded, 'details' | 'lens' | 'optics'>> {
  const raw = new LibRaw()
  try {
    // The decoder takes ownership of the bytes it is given, so pass a copy.
    await raw.open(bytes.slice(), { ...LINEAR_SETTINGS, halfSize })
    const preview = await thumbnailBitmap(raw)
    const image = await raw.imageData()
    if (!image || image.colors !== 3 || !(image.data instanceof Uint16Array)) {
      throw new Error('This RAW file uses a layout the decoder can’t read.')
    }
    const baseGain = baseGainFrom(preview, image.data)
    preview?.close()
    const meta = await raw.metadata(true)
    return {
      source: { kind: 'raw', width: image.width, height: image.height, pixels: image.data, baseGain },
      info: {
        camera: [meta?.camera_make, meta?.camera_model].filter(Boolean).join(' ') || undefined,
        iso: meta?.iso_speed || undefined,
        shutter: meta?.shutter || undefined,
        aperture: meta?.aperture || undefined,
        focalLength: meta?.focal_len || undefined,
        lens: meta?.lens?.Lens || meta?.lens?.makernotes.Lens || undefined
      }
    }
  } finally {
    raw.dispose()
  }
}

const number = (value: unknown): number | undefined => (typeof value === 'number' ? value : undefined)

function infoFrom(details: Details): ShotInfo {
  const [make, model] = [details['Make'], details['Model']].map((name) => (name ? String(name) : ''))
  return {
    // Many models already begin with the maker's name.
    camera: (model!.toLowerCase().startsWith(make!.toLowerCase().split(' ')[0]!) ? model : `${make} ${model}`)?.trim() || undefined,
    iso: number(details['ISO']),
    shutter: number(details['ExposureTime']),
    aperture: number(details['FNumber']),
    focalLength: number(details['FocalLength']),
    lens: typeof details['LensModel'] === 'string' ? details['LensModel'] : undefined
  }
}

let worker: Worker | null = null
let queue: Promise<unknown> = Promise.resolve()
/** Opens a TIFF or HEIC in the worker, one at a time. */
function decodeFile(bytes: Uint8Array<ArrayBuffer>, kind: FileRequest['kind'], maxSize: number): Promise<Exclude<FileReply, { error: string }>> {
  const job = queue.then(async () => {
    worker ??= new Worker(new URL('./files.worker.ts', import.meta.url), { type: 'module' })
    const running = worker
    const reply = await new Promise<FileReply>((resolve) => {
      running.onmessage = (event: MessageEvent<FileReply>) => resolve(event.data)
      running.onerror = (event) => {
        worker = null
        resolve({ error: event.message })
      }
      running.postMessage({ bytes, kind, maxSize } satisfies FileRequest)
    })
    if ('error' in reply) throw new Error(reply.error)
    return reply
  })
  queue = job.catch(() => {})
  return job
}

async function lensFor(details: Details): Promise<Pick<Decoded, 'lens' | 'optics'>> {
  const { found, optics } = opticsOf(await loadLenses(), details)
  return { lens: found, optics }
}

/** Reads and decodes a photo. Pass maxSize to fit what the graphics card can hold. */
export async function decodePhoto(photo: Photo, maxSize: number): Promise<Decoded> {
  const bytes = await window.api.library.readPhoto(photo.id)
  if (photo.isRaw) {
    const full = await decodeRaw(bytes, false)
    const decoded = Math.max(full.source.width, full.source.height) > maxSize ? await decodeRaw(bytes, true) : full
    const details = await readDetails(bytes, decoded.info)
    return { ...decoded, info: { ...infoFrom(details), ...decoded.info }, details, ...(await lensFor(details)) }
  }
  const details = await readDetails(bytes)
  const extension = extensionOf(photo.name)
  if (TIFF_EXTENSIONS.includes(extension) || HEIC_EXTENSIONS.includes(extension)) {
    const { picture, note } = await decodeFile(bytes, TIFF_EXTENSIONS.includes(extension) ? 'tiff' : 'heic', maxSize)
    const source: Source = { kind: 'deep', ...picture, gain: note?.gain ?? 1, contrast: note?.contrast ?? 0 }
    return { source, info: infoFrom(details), details, ...(await lensFor(details)) }
  }
  let bitmap = await createImageBitmap(new Blob([bytes]), { imageOrientation: 'from-image', premultiplyAlpha: 'none' })
  const scale = maxSize / Math.max(bitmap.width, bitmap.height)
  if (scale < 1) {
    const large = bitmap
    bitmap = await createImageBitmap(large, {
      resizeWidth: Math.floor(large.width * scale),
      resizeHeight: Math.floor(large.height * scale),
      resizeQuality: 'high'
    })
    large.close()
  }
  return { source: { kind: 'bitmap', width: bitmap.width, height: bitmap.height, bitmap }, info: infoFrom(details), details, ...(await lensFor(details)) }
}

/** Quarter turns for the orientation codes LibRaw reports. */
const TURNS: Record<number, number> = { 3: 2, 5: 3, 6: 1 }

async function turn(bitmap: ImageBitmap, turns: number): Promise<ImageBitmap> {
  const sideways = turns % 2 === 1
  const canvas = new OffscreenCanvas(sideways ? bitmap.height : bitmap.width, sideways ? bitmap.width : bitmap.height)
  const context = canvas.getContext('2d')!
  context.translate(canvas.width / 2, canvas.height / 2)
  context.rotate((turns * Math.PI) / 2)
  context.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2)
  bitmap.close()
  return canvas.transferToImageBitmap()
}

/** The quickest picture of a photo: a RAW file's embedded preview, or the file itself. */
export async function decodePreview(photo: Photo): Promise<ImageBitmap | null> {
  if (!photo.isRaw && !IMAGE_EXTENSIONS.includes(extensionOf(photo.name))) return null
  const bytes = await window.api.library.readPhoto(photo.id)
  if (!photo.isRaw) return createImageBitmap(new Blob([bytes]), { imageOrientation: 'from-image' })
  const raw = new LibRaw()
  try {
    await raw.open(bytes, {})
    const thumb = await raw.thumbnailData().catch(() => undefined)
    if (thumb?.format !== 'jpeg') return null
    const jpeg = new Uint8Array(thumb.data)
    const bitmap = await createImageBitmap(new Blob([jpeg]), { imageOrientation: 'from-image' })
    // Some cameras tag the preview's own orientation; others only tag the RAW file.
    const tagged = ((await exifr.orientation(jpeg).catch(() => undefined)) ?? 1) !== 1
    const turns = TURNS[(await raw.metadata())?.flip ?? 0] ?? 0
    return tagged || turns === 0 ? bitmap : turn(bitmap, turns)
  } finally {
    raw.dispose()
  }
}
