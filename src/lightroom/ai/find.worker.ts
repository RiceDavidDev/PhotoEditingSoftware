/**
 * Finds the subject or the sky in a photo. Runs in a worker, so the window keeps
 * responding, and entirely on this computer.
 */
import * as ort from 'onnxruntime-web/wasm'
import loader from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url'
import wasm from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url'
import { guidedFilter } from './guided'
import skyModel from './models/sky.onnx?url'
import subjectModel from './models/subject.onnx?url'
import type { Findable } from '@shared/types'

export interface FindRequest {
  what: Findable
  image: ImageData
}
export type FindReply = { mask: Uint8Array<ArrayBuffer> } | { missing: true } | { error: string }

ort.env.wasm.wasmPaths = { mjs: loader, wasm }
ort.env.wasm.numThreads = 1

const MODELS = {
  // Average brightness and spread of the pictures it learned from.
  subject: { url: subjectModel, size: 320, mean: [0.485, 0.456, 0.406], spread: [0.229, 0.224, 0.225] },
  sky: { url: skyModel, size: 513, mean: [0.5, 0.5, 0.5], spread: [0.5, 0.5, 0.5] }
}
/** Which of the sky model's 151 answers is "sky". */
const SKY = 3
const sessions = new Map<Findable, Promise<ort.InferenceSession>>()

const smoothstep = (from: number, to: number, v: number): number => {
  const t = Math.min(1, Math.max(0, (v - from) / (to - from)))
  return t * t * (3 - 2 * t)
}

/** Stretches a small square of values over the photo, blending between them. */
function enlarge(small: Float32Array, size: number, width: number, height: number): Float32Array {
  const out = new Float32Array(width * height)
  for (let y = 0; y < height; y++) {
    const v = Math.min(size - 1, Math.max(0, ((y + 0.5) / height) * size - 0.5))
    const top = Math.floor(v)
    const below = Math.min(size - 1, top + 1)
    for (let x = 0; x < width; x++) {
      const u = Math.min(size - 1, Math.max(0, ((x + 0.5) / width) * size - 0.5))
      const left = Math.floor(u)
      const right = Math.min(size - 1, left + 1)
      const a = small[top * size + left]! + (small[top * size + right]! - small[top * size + left]!) * (u - left)
      const b = small[below * size + left]! + (small[below * size + right]! - small[below * size + left]!) * (u - left)
      out[y * width + x] = a + (b - a) * (v - top)
    }
  }
  return out
}

async function find({ what, image }: FindRequest): Promise<FindReply> {
  const model = MODELS[what]
  if (!sessions.has(what)) sessions.set(what, ort.InferenceSession.create(model.url, { executionProviders: ['wasm'] }))
  const session = await sessions.get(what)!

  const { size } = model
  const whole = new OffscreenCanvas(image.width, image.height)
  whole.getContext('2d')!.putImageData(image, 0, 0)
  const square = new OffscreenCanvas(size, size)
  const context = square.getContext('2d')!
  context.imageSmoothingQuality = 'high'
  context.drawImage(whole, 0, 0, size, size)
  const { data } = context.getImageData(0, 0, size, size)
  const input = new Float32Array(3 * size * size)
  for (let i = 0; i < size * size; i++) {
    for (let c = 0; c < 3; c++) input[c * size * size + i] = (data[i * 4 + c]! / 255 - model.mean[c]!) / model.spread[c]!
  }
  const answer = await session.run({ [session.inputNames[0]!]: new ort.Tensor('float32', input, [1, 3, size, size]) })
  const output = answer[session.outputNames[0]!]!
  const values = output.data as Float32Array
  const side = output.dims.at(-1)!
  let rough = values.slice(0, side * side)
  if (what === 'sky') {
    // One score for each kind of thing. Turn them into the chance that it's sky.
    const kinds = output.dims[1]!
    for (let i = 0; i < side * side; i++) {
      let total = 0
      for (let k = 0; k < kinds; k++) total += Math.exp(values[k * side * side + i]! - values[SKY * side * side + i]!)
      rough[i] = 1 / total
    }
  }
  const sure = rough.reduce((count, value) => count + Number(value > 0.6), 0)
  if (sure < side * side * 0.003) return { missing: true }

  const { width, height } = image
  const rgb = [0, 1, 2].map((c) => Float32Array.from({ length: width * height }, (_, i) => image.data[i * 4 + c]! / 255)) as [Float32Array, Float32Array, Float32Array]
  // Look about as far as the rough answer is coarse.
  const reach = Math.max(3, Math.round((Math.max(width, height) / side) * 1.5))
  const fine = guidedFilter(rgb, enlarge(rough, side, width, height), width, height, reach, 1e-4)
  return { mask: Uint8Array.from(fine, (value) => smoothstep(0.12, 0.88, value) * 255) }
}

addEventListener('message', (event: MessageEvent<FindRequest>) => {
  find(event.data)
    .catch((error: unknown): FindReply => ({ error: error instanceof Error ? error.message : String(error) }))
    .then((reply) => postMessage(reply))
})
