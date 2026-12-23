import { fullSettings, isDefault } from '@shared/settings'
import type { Photo } from '@shared/types'
import { DevelopRenderer } from '../gpu/renderer'
import { decodePhoto, decodePreview } from './decode'

/**
 * Off-screen rendering for thumbnails, exports and the Photoshop side. One
 * renderer does one photo at a time, so a big batch can't exhaust memory.
 */
let renderer: DevelopRenderer | null = null
let queue: Promise<unknown> = Promise.resolve()

export function renderPhoto(photo: Photo, longEdge = Infinity): Promise<ImageData> {
  const job = queue.then(async () => {
    renderer ??= new DevelopRenderer(new OffscreenCanvas(1, 1))
    const { source } = await decodePhoto(photo, renderer.maxSize)
    try {
      renderer.load(source)
      return renderer.renderPixels(fullSettings(photo.settings), longEdge)
    } finally {
      renderer.unload()
      if (source.kind === 'bitmap') source.bitmap.close()
    }
  })
  queue = job.catch(() => {})
  return job
}

export type ExportFormat = 'image/jpeg' | 'image/png' | 'image/webp'

export async function encodeImage(image: ImageData, format: ExportFormat, quality = 0.9): Promise<Uint8Array<ArrayBuffer>> {
  const canvas = new OffscreenCanvas(image.width, image.height)
  canvas.getContext('2d')!.putImageData(image, 0, 0)
  const blob = await canvas.convertToBlob({ type: format, quality })
  return new Uint8Array(await blob.arrayBuffer())
}

const THUMB_SIZE = 512

export async function makeThumb(photo: Photo): Promise<Uint8Array<ArrayBuffer>> {
  // An unedited photo can use the camera's own preview, which is much faster.
  const preview = isDefault(photo.settings) ? await decodePreview(photo) : null
  if (!preview) return encodeImage(await renderPhoto(photo, THUMB_SIZE), 'image/jpeg', 0.85)
  const scale = Math.min(1, THUMB_SIZE / Math.max(preview.width, preview.height))
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(preview.width * scale)), Math.max(1, Math.round(preview.height * scale)))
  const context = canvas.getContext('2d')!
  context.imageSmoothingQuality = 'high'
  context.drawImage(preview, 0, 0, canvas.width, canvas.height)
  preview.close()
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 })
  return new Uint8Array(await blob.arrayBuffer())
}
