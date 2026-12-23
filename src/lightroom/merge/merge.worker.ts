/** Does the heavy work of merging, away from the window, so that the window stays responsive. */
import { fit, writeNote, type Deep, type MergeNote } from '../image/deep'
import { buildTiff, type Details } from '../image/metadata'
import { fromHalf } from '../image/tiff'
import { findScene, type Scene } from './cameras'
import { mergeHdr, planHdr, type HdrPlan, type Shot } from './hdr'
import { drawPanorama, frameOf, planPanorama, previewPanorama, shapesFor, type Layout, type Shape } from './panorama'

export interface MergePhoto extends Shot {
  gain: number
  contrast: number
  details: Details
}
export type MergeRequest =
  | { do: 'add'; photo: MergePhoto }
  | { do: 'plan'; kind: 'hdr' | 'panorama' }
  | { do: 'preview' | 'save'; options: MergeOptions }
export interface MergeOptions {
  /** HDR: use one photo for anything that moved. */
  removeMovement: boolean
  /** Panorama: null picks the best. */
  shape: Shape | null
  crop: boolean
}
export type MergeReply =
  | { type: 'progress'; text: string; done: number }
  | { type: 'planned'; shapes: Shape[]; left: number[] }
  | { type: 'preview'; picture: Deep; note: MergeNote; width: number; height: number }
  | { type: 'saved'; bytes: Uint8Array<ArrayBuffer> }
  | { type: 'error'; message: string }

const photos: MergePhoto[] = []
let hdr: HdrPlan | null = null
let scene: Scene | null = null
let shapes: Shape[] = []
let layout: Layout | null = null

const reply = (message: MergeReply, transfer: Transferable[] = []): void => postMessage(message, { transfer })
const say = (text: string, done: number): void => reply({ type: 'progress', text, done: Math.min(1, Math.max(0, done)) })

/** How much light a photo let in, from its shutter speed, sensitivity and aperture. */
function stopsOf(details: Details): number | null {
  const [time, iso, aperture] = [details['ExposureTime'], details['ISO'] ?? 100, details['FNumber'] || 1].map(Number) as [number, number, number]
  const stops = Math.log2((time * iso) / aperture ** 2)
  return Number.isFinite(stops) ? stops : null
}

function plan(kind: 'hdr' | 'panorama'): void {
  if (kind === 'hdr') hdr = planHdr(photos.map((photo) => ({ ...photo, stops: stopsOf(photo.details) })), say)
  else {
    const wide = Number(photos[0]!.details['FocalLengthIn35mmFormat'])
    scene = findScene(photos.map(({ picture }) => picture), wide > 4 ? wide : null, say)
    shapes = shapesFor(scene)
  }
  reply({ type: 'planned', shapes, left: scene?.left ?? [] })
}

function layoutFor(shape: Shape): Layout {
  if (layout?.shape !== shape) layout = planPanorama(scene!, photos.map(({ picture }) => picture), shape, say)
  return layout
}

/** The photo that the result takes its brightness and camera details from. */
function main(): { photo: MergePhoto; note: MergeNote } {
  const photo = photos[hdr ? hdr.reference : scene!.views[0]!.index]!
  return { photo, note: { gain: photo.gain * photo.picture.scale, contrast: photo.contrast } }
}

function preview(options: MergeOptions): void {
  let small
  let size: [number, number]
  if (hdr) {
    const pictures = photos.map(({ picture }) => fit(picture, 1400))
    const { width, height } = photos[hdr.reference]!.picture
    small = mergeHdr(hdr, pictures, Math.round(width / pictures[hdr.reference]!.width), options.removeMovement, say)
    size = [width, height]
  } else {
    const plan = layoutFor(options.shape ?? shapes[0]!)
    small = previewPanorama(plan, options.crop)
    const frame = frameOf(plan, options.crop)
    size = [frame[2] * plan.step, frame[3] * plan.step]
  }
  const light = Float32Array.from(small.halves, fromHalf)
  const scale = light.reduce((most, v) => Math.max(most, v), 1)
  const pixels = Uint16Array.from(light, (v) => Math.sqrt(v / scale) * 65535)
  reply({ type: 'preview', picture: { width: small.width, height: small.height, pixels, scale }, note: main().note, width: size[0], height: size[1] }, [pixels.buffer])
}

async function deflate(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer())
}

async function save(options: MergeOptions): Promise<void> {
  const pictures = photos.map(({ picture }) => picture)
  const { width, height, halves } = hdr ? mergeHdr(hdr, pictures, 1, options.removeMovement, say) : drawPanorama(scene!, layoutFor(options.shape ?? shapes[0]!), pictures, options.crop, say)
  const { photo, note } = main()
  const details = { ...photo.details }
  // A joined view has no single lens, so nothing should try to correct for one.
  if (!hdr) for (const name of ['LensModel', 'LensMake', 'FocalLength', 'FocalLengthIn35mmFormat']) delete details[name]
  const rows = 128
  const strips: Uint8Array[] = []
  for (let y = 0; y < height; y += rows) {
    say('Packing the file', y / height)
    const band = halves.subarray(y * width * 3, Math.min(height, y + rows) * width * 3)
    strips.push(await deflate(new Uint8Array(band.buffer, band.byteOffset, band.byteLength)))
  }
  const bytes = buildTiff(details, width, height, rows, strips, writeNote(note))
  reply({ type: 'saved', bytes }, [bytes.buffer])
}

addEventListener('message', async ({ data }: MessageEvent<MergeRequest>) => {
  try {
    if (data.do === 'add') photos.push(data.photo)
    else if (data.do === 'plan') plan(data.kind)
    else if (data.do === 'preview') preview(data.options)
    else await save(data.options)
  } catch (error) {
    reply({ type: 'error', message: error instanceof Error ? error.message : String(error) })
  }
})
