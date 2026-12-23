/** Opens the picture formats that the browser engine can't: TIFF, and the HEIC files iPhones make. */
import heif from 'libheif-js/libheif-wasm/libheif-bundle.mjs'
import { squeeze, type Deep, type MergeNote } from './deep'
import { DISPLAY_P3, readProfile, type Profile } from './icc'
import { decodeTiff, toDeep } from './tiff'

export interface FileRequest {
  bytes: Uint8Array<ArrayBuffer>
  kind: 'tiff' | 'heic'
  maxSize: number
}
export type FileReply = { picture: Deep; note: MergeNote | null } | { error: string }

interface HeifImage {
  is_primary?(): boolean
  get_width(): number
  get_height(): number
  display(target: { data: Uint8ClampedArray; width: number; height: number }, done: (result: { data: Uint8ClampedArray } | null) => void): void
  free(): void
}
interface Heif {
  ready?: Promise<unknown>
  HeifDecoder: new () => { decode(bytes: Uint8Array): HeifImage[] }
}
let reader: Heif | null = null

/** HEIC keeps its color profile in a box marked "colr" near the start. */
function heicProfile(bytes: Uint8Array): Profile | null {
  const mark = [0x63, 0x6f, 0x6c, 0x72]
  const end = Math.min(bytes.length - 12, 200_000)
  let named: Profile | null = null
  for (let i = 4; i < end; i++) {
    if (!mark.every((value, k) => bytes[i + k] === value)) continue
    const view = new DataView(bytes.buffer, bytes.byteOffset + i)
    const type = String.fromCharCode(...bytes.subarray(i + 4, i + 8))
    if (type === 'prof' || type === 'rICC') return readProfile(bytes.subarray(i + 8, i - 4 + new DataView(bytes.buffer, bytes.byteOffset + i - 4).getUint32(0)))
    if (type === 'nclx' && view.getUint16(8) === 12) named = DISPLAY_P3
  }
  return named
}

async function decodeHeic(bytes: Uint8Array<ArrayBuffer>): Promise<Deep> {
  reader ??= heif() as unknown as Heif
  await reader.ready
  const images = new reader.HeifDecoder().decode(bytes)
  if (images.length === 0) throw new Error('This HEIC file could not be read.')
  const image = images.find((one) => one.is_primary?.()) ?? images[0]!
  try {
    const [width, height] = [image.get_width(), image.get_height()]
    const result = await new Promise<{ data: Uint8ClampedArray } | null>((resolve) =>
      image.display({ data: new Uint8ClampedArray(width * height * 4), width, height }, resolve)
    )
    if (!result) throw new Error('This HEIC file could not be read.')
    return toDeep(width, height, result.data, 4, 255, heicProfile(bytes))
  } finally {
    for (const one of images) one.free()
  }
}

addEventListener('message', async (event: MessageEvent<FileRequest>) => {
  const { bytes, kind, maxSize } = event.data
  try {
    const { picture, note } = kind === 'tiff' ? decodeTiff(bytes) : { picture: await decodeHeic(bytes), note: null }
    const fitted = squeeze(picture, maxSize)
    postMessage({ picture: fitted, note } satisfies FileReply, { transfer: [fitted.pixels.buffer] })
  } catch (error) {
    postMessage({ error: error instanceof Error ? error.message : String(error) } satisfies FileReply)
  }
})
