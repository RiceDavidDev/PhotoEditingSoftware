import type { Findable, Mask } from '@shared/types'
import type { FindReply, FindRequest } from './find.worker'

/** An area that was found in a photo: one byte per pixel, 255 inside. Covers the whole original file. */
export interface Area {
  width: number
  height: number
  data: Uint8Array<ArrayBuffer>
}

/**
 * Areas are pictures, too big for the catalog, so the recipe holds only an id
 * and each one is a small PNG in the app's data folder.
 */
const areas = new Map<string, Area | null>()
export const areaOf = (id: string): Area | null => areas.get(id) ?? null

async function toPng({ width, height, data }: Area): Promise<Uint8Array<ArrayBuffer>> {
  const image = new ImageData(width, height)
  data.forEach((value, i) => image.data.set([value, value, value, 255], i * 4))
  const canvas = new OffscreenCanvas(width, height)
  canvas.getContext('2d')!.putImageData(image, 0, 0)
  return new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())
}

async function fromPng(png: Uint8Array<ArrayBuffer>): Promise<Area> {
  const bitmap = await createImageBitmap(new Blob([png]))
  const { width, height } = bitmap
  const context = new OffscreenCanvas(width, height).getContext('2d')!
  context.drawImage(bitmap, 0, 0)
  const { data } = context.getImageData(0, 0, width, height)
  return { width, height, data: Uint8Array.from({ length: width * height }, (_, i) => data[i * 4]!) }
}

/** Reads the areas that these masks need, so that drawing can use them right away. */
export async function loadAreas(masks: Mask[]): Promise<void> {
  await Promise.all(
    masks.map(async ({ area }) => {
      if (!area || areas.has(area)) return
      const png = await window.api.library.readArea(area)
      // A missing file switches its mask off instead of stopping the photo from opening.
      areas.set(area, png && (await fromPng(png)))
    })
  )
}

let worker: Worker | null = null
/** Finds the subject or sky and returns the new area's id, or null if there is none. */
export async function findArea(what: Findable, image: ImageData): Promise<string | null> {
  worker ??= new Worker(new URL('./find.worker.ts', import.meta.url), { type: 'module' })
  const running = worker
  const reply = await new Promise<FindReply>((resolve) => {
    running.onmessage = (event: MessageEvent<FindReply>) => resolve(event.data)
    running.onerror = (event) => resolve({ error: event.message || 'The search could not start.' })
    running.postMessage({ what, image } satisfies FindRequest)
  })
  if ('error' in reply) {
    worker = null
    running.terminate()
    throw new Error(`Couldn’t search this photo. ${reply.error}`)
  }
  if ('missing' in reply) return null
  const id = crypto.randomUUID()
  const area = { width: image.width, height: image.height, data: reply.mask }
  await window.api.library.writeArea(id, await toPng(area))
  areas.set(id, area)
  return id
}
