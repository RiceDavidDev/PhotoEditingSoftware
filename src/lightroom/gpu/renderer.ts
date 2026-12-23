import { defaultSettings } from '@shared/settings'
import { MIXER_BANDS, type DevelopSettings, type Mask, type Spot, type Stroke } from '@shared/types'
import { areaOf } from '../ai/areas'
import type { Source } from '../image/decode'
import { wheelTint, whiteBalanceMatrix } from './color'
import type { OpticsOf } from '../lens/lens'
import { bakeCurves, LUT_SIZE } from './curve'
import { outputSize, warpFor } from './geometry'
import { createContext, createTarget, createTexture, deleteTarget, Program, type Target } from './gl'
import { findSource, MAX_POINTS, outline, pairs, thin, type Point } from './paths'
import { BLUR_SHADER, COPY_SHADER, DEVELOP_SHADER, HEAL_SHADER, LUMA_SHADER, MAX_MASKS, RESOLVE_SHADER, STROKE_SHADER } from './shaders'

/** Which part of the finished photo a canvas shows, in canvas pixels. */
export interface Viewport {
  x: number
  y: number
  width: number
  height: number
}

/** Drawn over the photo on screen, never in an export. */
export interface Overlay {
  clipping?: boolean
  /** The id of a mask to tint red. */
  mask?: string | null
}

const BACKGROUND = 0x1c / 255
/** Extra border around the first pass, so sharpening can look past the edge. */
const PAD = 8
/** Exports are drawn in squares, because Windows stops a graphics card that works too long on one job. */
const TILE = 1024
/** Longest side of a painted mask. Masks are soft, so they need less detail than the photo. */
const BRUSH_SIZE = 2048

/** A painted mask on the graphics card. */
interface Painted {
  /** Its layer in the shared stack of masks. */
  layer: number
  /** Every stroke but the newest, so that painting only redraws the newest. */
  base: Target
  baseStrokes: Stroke[]
  strokes: Stroke[] | null
}

/** A healed spot, with the pixels it covered so that it can be taken back. */
interface Healed {
  spot: Spot
  backup: Target
  x: number
  y: number
}

/** Holds one photo on the graphics card and draws it with any settings. */
export class DevelopRenderer {
  readonly maxSize: number
  private readonly gl: WebGL2RenderingContext
  private readonly lumaPass: Program
  private readonly blurPass: Program
  private readonly resolvePass: Program
  private readonly developPass: Program
  private readonly strokePass: Program
  private readonly copyPass: Program
  private readonly healPass: Program
  private readonly curves: WebGLTexture
  private bakedCurves = ''
  private photo: WebGLTexture | null = null
  private blur: Target | null = null
  private width = 0
  private height = 0
  private baseGain = 1
  /** The most light a pixel of this photo can hold, where 1 is white. */
  private brightest = 1
  private optics: OpticsOf = () => null
  private baseContrast = 0
  /** Typical noise in the photo that is loaded, measured once. */
  private noise = 0.004
  /** First passes kept for reuse: moving most sliders only needs the second pass. */
  private readonly kept = new Map<string, { key: string; target: Target }>()
  private format: number
  private healed: Healed[] = []
  /** Goes up whenever healing changes the photo, which makes kept passes stale. */
  private revision = 0
  private brushes: { stack: WebGLTexture; framebuffer: WebGLFramebuffer; scratch: Target; width: number; height: number } | null = null
  private readonly painted = new Map<string, Painted>()

  constructor(private readonly canvas: HTMLCanvasElement | OffscreenCanvas) {
    const gl = (this.gl = createContext(canvas))
    this.format = gl.RGBA16F
    this.maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number
    this.lumaPass = new Program(gl, LUMA_SHADER)
    this.blurPass = new Program(gl, BLUR_SHADER)
    this.resolvePass = new Program(gl, RESOLVE_SHADER)
    this.developPass = new Program(gl, DEVELOP_SHADER)
    this.strokePass = new Program(gl, STROKE_SHADER)
    this.copyPass = new Program(gl, COPY_SHADER)
    this.healPass = new Program(gl, HEAL_SHADER)
    this.curves = createTexture(gl)
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, LUT_SIZE, 1)
  }

  get hasPhoto(): boolean {
    return this.photo !== null
  }

  /** Copies a decoded photo to the graphics card. The source can be freed afterwards. */
  load(source: Source, optics: OpticsOf = () => null): void {
    const { gl } = this
    this.unload()
    this.optics = optics
    this.width = source.width
    this.height = source.height
    const photo = createTexture(gl, gl.LINEAR_MIPMAP_LINEAR)
    this.format = source.kind === 'bitmap' ? gl.SRGB8_ALPHA8 : gl.RGBA16F
    const levels = Math.floor(Math.log2(Math.max(source.width, source.height))) + 1
    if (source.kind === 'bitmap') {
      this.baseGain = 1
      this.brightest = 1
      this.baseContrast = 0
      // This format makes the GPU convert sRGB to linear light on every read.
      gl.texStorage2D(gl.TEXTURE_2D, levels, gl.SRGB8_ALPHA8, source.width, source.height)
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source.bitmap)
    } else {
      const deep = source.kind === 'deep'
      this.baseGain = deep ? source.gain : source.baseGain
      this.brightest = deep ? source.scale : 1
      this.baseContrast = deep ? source.contrast : 0.4
      const light = (value: number): number => (deep ? (value / 65535) ** 2 * source.scale : value / 65535)
      const table = Float32Array.from({ length: 65536 }, (_, value) => light(value))
      gl.texStorage2D(gl.TEXTURE_2D, levels, gl.RGBA16F, source.width, source.height)
      // Upload in strips so a large RAW file doesn't need a second full-size copy.
      const rows = 256
      const strip = new Float32Array(source.width * rows * 4).fill(1)
      for (let y = 0; y < source.height; y += rows) {
        const count = Math.min(rows, source.height - y)
        let from = y * source.width * 3
        for (let to = 0; to < source.width * count * 4; to += 4, from += 3) {
          strip[to] = table[source.pixels[from]!]!
          strip[to + 1] = table[source.pixels[from + 1]!]!
          strip[to + 2] = table[source.pixels[from + 2]!]!
        }
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y, source.width, count, gl.RGBA, gl.FLOAT, strip)
      }
    }
    gl.generateMipmap(gl.TEXTURE_2D)
    this.photo = photo
    this.blur = this.makeBlur(photo)
    this.noise = this.measureNoise()
  }

  unload(): void {
    if (this.photo) this.gl.deleteTexture(this.photo)
    if (this.blur) deleteTarget(this.gl, this.blur)
    this.photo = this.blur = null
    for (const { backup } of this.healed) deleteTarget(this.gl, backup)
    this.healed = []
    for (const { base } of this.painted.values()) deleteTarget(this.gl, base)
    this.painted.clear()
    if (this.brushes) {
      this.gl.deleteTexture(this.brushes.stack)
      this.gl.deleteFramebuffer(this.brushes.framebuffer)
      deleteTarget(this.gl, this.brushes.scratch)
      this.brushes = null
    }
    for (const { target } of this.kept.values()) deleteTarget(this.gl, target)
    this.kept.clear()
  }

  /** Frees everything, including the graphics context. */
  dispose(): void {
    this.unload()
    this.gl.getExtension('WEBGL_lose_context')?.loseContext()
  }

  private makeBlur(photo: WebGLTexture): Target {
    const { gl } = this
    const scale = Math.min(1, 512 / Math.max(this.width, this.height))
    const w = Math.max(1, Math.round(this.width * scale))
    const h = Math.max(1, Math.round(this.height * scale))
    const first = createTarget(gl, w, h, gl.RG16F)
    const second = createTarget(gl, w, h, gl.RG16F)
    gl.viewport(0, 0, w, h)
    gl.activeTexture(gl.TEXTURE0)

    this.lumaPass.use()
    gl.bindFramebuffer(gl.FRAMEBUFFER, first.framebuffer)
    gl.bindTexture(gl.TEXTURE_2D, photo)
    gl.uniform1i(this.lumaPass.at('uPhoto'), 0)
    gl.uniform1f(this.lumaPass.at('uBaseGain'), this.baseGain)
    this.lumaPass.draw()

    this.blurPass.use()
    gl.uniform1i(this.blurPass.at('uImage'), 0)
    gl.bindFramebuffer(gl.FRAMEBUFFER, second.framebuffer)
    gl.bindTexture(gl.TEXTURE_2D, first.texture)
    gl.uniform2f(this.blurPass.at('uStep'), 1 / w, 0)
    this.blurPass.draw()
    gl.bindFramebuffer(gl.FRAMEBUFFER, first.framebuffer)
    gl.bindTexture(gl.TEXTURE_2D, second.texture)
    gl.uniform2f(this.blurPass.at('uStep'), 0, 1 / h)
    this.blurPass.draw()

    deleteTarget(gl, second)
    return first
  }

  /** Tells a shader which part of the photo it is drawing. */
  private placePhoto(pass: Program, settings: DevelopSettings, width: number, height: number, view: Viewport): void {
    const { gl } = this
    const warp = warpFor(this.width, this.height, settings.geometry, this.optics(settings.lens))
    gl.uniform1i(pass.at('uUseOptics'), Number(warp.optics !== null))
    if (warp.optics) {
      gl.uniform1fv(pass.at('uLensBend'), warp.optics.bend)
      gl.uniform3fv(pass.at('uLensRed'), warp.optics.red)
      gl.uniform3fv(pass.at('uLensBlue'), warp.optics.blue)
      gl.uniform3fv(pass.at('uLensLight'), warp.optics.light)
    }
    gl.uniform4f(pass.at('uView'), width / view.width, height / view.height, -view.x / view.width, -view.y / view.height)
    gl.uniform3fv(pass.at('uToSourceX'), warp.affine.slice(0, 3))
    gl.uniform3fv(pass.at('uToSourceY'), warp.affine.slice(3))
    gl.uniform2fv(pass.at('uTilt'), warp.tilt)
    gl.uniform1f(pass.at('uBend'), warp.bend)
    gl.uniform1f(pass.at('uFill'), warp.fill)
    gl.uniform2fv(pass.at('uShape'), warp.shape)
    gl.uniform2f(pass.at('uTexel'), 1 / this.width, 1 / this.height)
    gl.uniform1f(pass.at('uPixelScale'), Math.abs(view.width) / outputSize(this.width, this.height, settings.geometry)[0])
  }

  /** Runs the first pass, or reuses the last one if nothing it depends on has changed. */
  private resolve(slot: string, settings: DevelopSettings, width: number, height: number, view: Viewport): Target {
    const { gl, resolvePass: pass } = this
    const { geometry, lens, denoise, denoiseColor } = settings
    const key = JSON.stringify([this.revision, geometry, lens, denoise, denoiseColor, width, height, view])
    const kept = this.kept.get(slot)
    if (kept?.key === key) return kept.target
    const [w, h] = [width + PAD * 2, height + PAD * 2]
    let target = kept?.target
    if (!target || target.width !== w || target.height !== h) {
      if (target) deleteTarget(gl, target)
      target = createTarget(gl, w, h, gl.RGBA16F)
    }
    this.kept.set(slot, { key, target })
    pass.use()
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.photo)
    gl.uniform1i(pass.at('uPhoto'), 0)
    this.placePhoto(pass, settings, w, h, { ...view, x: view.x + PAD, y: view.y + PAD })
    gl.uniform1f(pass.at('uGain'), this.baseGain)
    // The first half of a slider fades the effect in; the rest makes it bolder.
    const reach = (amount: number, least: number, most: number): number => this.noise * (least + (most - least) * (amount / 100))
    gl.uniform1f(pass.at('uLumaNoise'), reach(denoise, 0.8, 3.5))
    gl.uniform1f(pass.at('uColorNoise'), reach(denoiseColor, 1, 5))
    gl.uniform1f(pass.at('uLumaMix'), Math.min(1, denoise / 50))
    gl.uniform1f(pass.at('uColorMix'), Math.min(1, denoiseColor / 25))
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer)
    gl.viewport(0, 0, w, h)
    pass.draw()
    return target
  }

  /** Reads linear color from a small area of the photo as shown, without any edits to its look. */
  private readLinear(settings: DevelopSettings, width: number, height: number, view: Viewport): Float32Array {
    const { gl } = this
    const target = this.resolve('probe', settings, width, height, view)
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer)
    const pixels = new Float32Array(width * height * 4)
    gl.readPixels(PAD, PAD, width, height, gl.RGBA, gl.FLOAT, pixels)
    return pixels
  }

  /**
   * Estimates noise from how much pixels differ from their neighbors. Detail
   * also causes differences, so use the calmest of several patches.
   */
  private measureNoise(): number {
    const size = 96
    const plain = defaultSettings()
    const spreads: number[] = []
    for (const v of [0.15, 0.4, 0.6, 0.85]) {
      for (const u of [0.15, 0.4, 0.6, 0.85]) {
        if (this.width < size * 2 || this.height < size * 2) continue
        const view = { x: size / 2 - u * this.width, y: size / 2 - v * this.height, width: this.width, height: this.height }
        const pixels = this.readLinear(plain, size, size, view)
        const light = Float32Array.from({ length: size * size }, (_, i) => {
          const at = (c: number): number => Math.sqrt(Math.max(0, pixels[i * 4 + c]! * this.baseGain))
          return at(0) * 0.25 + at(1) * 0.5 + at(2) * 0.25
        })
        const bumps: number[] = []
        for (let y = 1; y < size - 1; y++) {
          for (let x = 1; x < size - 1; x++) {
            const i = y * size + x
            // This pattern cancels flat areas and even slopes, leaving only noise.
            const bump =
              light[i - size - 1]! + light[i - size + 1]! + light[i + size - 1]! + light[i + size + 1]! -
              2 * (light[i - size]! + light[i + size]! + light[i - 1]! + light[i + 1]!) + 4 * light[i]!
            bumps.push(Math.abs(bump))
          }
        }
        bumps.sort((a, b) => a - b)
        spreads.push(bumps[bumps.length >> 1]! / 0.6745 / 6)
      }
    }
    spreads.sort((a, b) => a - b)
    return Math.min(0.12, Math.max(0.004, spreads[spreads.length >> 2] ?? 0))
  }

  private get shape(): [number, number] {
    const half = Math.hypot(this.width, this.height) / 2
    return [this.width / half, this.height / half]
  }

  private setPath(pass: Program, path: Point[], radius: number): void {
    const { gl } = this
    gl.uniform2fv(pass.at('uPath'), path.flat())
    gl.uniform1i(pass.at('uPathCount'), path.length)
    gl.uniform1f(pass.at('uRadius'), radius)
    gl.uniform2fv(pass.at('uShape'), this.shape)
  }

  /** Brings the photo on the graphics card in line with a list of spots. */
  private heal(spots: Spot[]): void {
    const { gl, healed } = this
    let same = 0
    while (same < healed.length && same < spots.length && JSON.stringify(healed[same]!.spot) === JSON.stringify(spots[same])) same++
    if (same === healed.length && same === spots.length) return
    // Spots can overlap, so take them back newest first, then apply from there on.
    while (healed.length > same) {
      const { backup, x, y } = healed.pop()!
      gl.bindFramebuffer(gl.FRAMEBUFFER, backup.framebuffer)
      gl.bindTexture(gl.TEXTURE_2D, this.photo)
      gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, x, y, 0, 0, backup.width, backup.height)
      deleteTarget(gl, backup)
    }
    gl.bindTexture(gl.TEXTURE_2D, this.photo)
    gl.generateMipmap(gl.TEXTURE_2D)
    for (const spot of spots.slice(same)) this.healOne(spot)
    if (this.blur) deleteTarget(gl, this.blur)
    this.blur = this.makeBlur(this.photo!)
    this.revision++
  }

  private healOne(spot: Spot): void {
    const { gl, healPass: pass, shape } = this
    const path = thin(pairs(spot.points))
    const xs = path.map(([x]) => x)
    const ys = path.map(([, y]) => y)
    const [rx, ry] = [spot.size / shape[0], spot.size / shape[1]]
    const x = Math.max(0, Math.floor((Math.min(...xs) - rx) * this.width) - 1)
    const y = Math.max(0, Math.floor((Math.min(...ys) - ry) * this.height) - 1)
    const w = Math.min(this.width, Math.ceil((Math.max(...xs) + rx) * this.width) + 1) - x
    const h = Math.min(this.height, Math.ceil((Math.max(...ys) + ry) * this.height) + 1) - y
    if (w <= 0 || h <= 0) return

    // Keep the pixels that are about to be covered.
    const backup = createTarget(gl, w, h, this.format)
    const reader = gl.createFramebuffer()!
    gl.bindFramebuffer(gl.FRAMEBUFFER, reader)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.photo, 0)
    gl.bindTexture(gl.TEXTURE_2D, backup.texture)
    gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, x, y, w, h)
    gl.deleteFramebuffer(reader)

    // A texture can't be read and drawn at once, so draw beside it and copy back.
    const inFrame = ([u, v]: Point): boolean => u >= 0 && v >= 0 && u <= 1 && v <= 1
    const edge = thin(outline(path, spot.size, shape).filter((at) => inFrame(at) && inFrame([at[0] + spot.dx, at[1] + spot.dy])))
    const result = createTarget(gl, w, h, this.format)
    pass.use()
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.photo)
    gl.uniform1i(pass.at('uPhoto'), 0)
    this.setPath(pass, path, spot.size)
    gl.uniform4f(pass.at('uArea'), x / this.width, y / this.height, w / this.width, h / this.height)
    gl.uniform2f(pass.at('uOffset'), spot.dx, spot.dy)
    if (edge.length > 0) gl.uniform2fv(pass.at('uEdge'), edge.flat())
    gl.uniform1i(pass.at('uEdgeCount'), edge.length)
    // Average a few pixels at each edge point, so noise there doesn't leave streaks.
    const radiusInPixels = spot.size * Math.hypot(this.width, this.height) * 0.5
    gl.uniform1f(pass.at('uEdgeLod'), Math.min(4, Math.max(0, Math.log2(radiusInPixels * 0.12))))
    gl.bindFramebuffer(gl.FRAMEBUFFER, result.framebuffer)
    gl.viewport(0, 0, w, h)
    pass.draw()
    gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, x, y, 0, 0, w, h)
    gl.generateMipmap(gl.TEXTURE_2D)
    deleteTarget(gl, result)
    this.healed.push({ spot, backup, x, y })
  }

  /** Chooses a clean area to cover a newly painted blemish with. */
  chooseSource(spots: Spot[], points: number[], size: number): { dx: number; dy: number } {
    this.heal(spots)
    const { shape } = this
    const path = thin(pairs(points), 24)
    const xs = path.map(([x]) => x)
    const ys = path.map(([, y]) => y)
    const reach = size * 7
    const left = Math.max(0, Math.min(...xs) - reach / shape[0])
    const right = Math.min(1, Math.max(...xs) + reach / shape[0])
    const top = Math.max(0, Math.min(...ys) - reach / shape[1])
    const bottom = Math.min(1, Math.max(...ys) + reach / shape[1])
    // Shrink the area so that the spot is about 12 pixels across.
    const cells = (span: number): number => Math.min(160, Math.max(8, Math.round((span / size) * 6)))
    const width = cells((right - left) * shape[0])
    const height = cells((bottom - top) * shape[1])
    const view = { x: (-left * width) / (right - left), y: (-top * height) / (bottom - top), width: width / (right - left), height: height / (bottom - top) }
    const flipped = this.readLinear(defaultSettings(), width, height, view)
    // Rows come back bottom first.
    const pixels = new Float32Array(flipped.length)
    for (let row = 0; row < height; row++) pixels.set(flipped.subarray(row * width * 4, (row + 1) * width * 4), (height - 1 - row) * width * 4)
    const [dx, dy] = findSource(path, size, shape, { pixels, width, height, left, top, right, bottom })
    return { dx, dy }
  }

  /** Draws a stroke into the scratch picture, then adds it to a mask or erases it from one. */
  private paintStroke(stroke: Stroke, into: WebGLFramebuffer): void {
    const { gl, strokePass: pass } = this
    const { scratch, width, height } = this.brushes!
    const path = pairs(stroke.points)
    gl.viewport(0, 0, width, height)
    gl.bindFramebuffer(gl.FRAMEBUFFER, scratch.framebuffer)
    gl.clearColor(0, 0, 0, 1)
    gl.clear(gl.COLOR_BUFFER_BIT)
    pass.use()
    gl.uniform1f(pass.at('uSoftness'), stroke.softness / 100)
    gl.enable(gl.BLEND)
    gl.blendEquation(gl.MAX)
    // Long strokes go in pieces. Each starts where the last ended, to leave no gap.
    for (let from = 0; from < path.length; from += MAX_POINTS - 1) {
      const piece = path.slice(from, from + MAX_POINTS)
      if (from > 0 && piece.length === 1) break
      this.setPath(pass, piece, stroke.size)
      pass.draw()
    }
    gl.blendEquation(gl.FUNC_ADD)
    this.copyPass.use()
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, scratch.texture)
    gl.uniform1i(this.copyPass.at('uImage'), 0)
    gl.bindFramebuffer(gl.FRAMEBUFFER, into)
    if (stroke.erase) gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_COLOR)
    else gl.blendEquation(gl.MAX)
    this.copyPass.draw()
    gl.blendEquation(gl.FUNC_ADD)
    gl.disable(gl.BLEND)
  }

  /** What a painted mask looks like before any strokes: empty, or the area that was found for it. */
  private startMask(mask: Mask, base: Target): void {
    const { gl, copyPass: pass } = this
    const area = mask.area ? areaOf(mask.area) : null
    gl.bindFramebuffer(gl.FRAMEBUFFER, base.framebuffer)
    gl.clearColor(0, 0, 0, 1)
    gl.clear(gl.COLOR_BUFFER_BIT)
    if (!area) return
    gl.activeTexture(gl.TEXTURE0)
    const texture = createTexture(gl)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, area.width, area.height, 0, gl.RED, gl.UNSIGNED_BYTE, area.data)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)
    gl.viewport(0, 0, base.width, base.height)
    pass.use()
    gl.uniform1i(pass.at('uImage'), 0)
    pass.draw()
    gl.deleteTexture(texture)
  }

  /** Makes sure a painted mask is up to date and returns its layer. */
  private paint(mask: Mask, inUse: Set<string>): number {
    const { gl } = this
    if (!this.brushes) {
      const scale = Math.min(1, BRUSH_SIZE / Math.max(this.width, this.height))
      const width = Math.max(1, Math.round(this.width * scale))
      const height = Math.max(1, Math.round(this.height * scale))
      const stack = gl.createTexture()!
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, stack)
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.R8, width, height, MAX_MASKS)
      for (const side of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, side, gl.LINEAR)
      for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, side, gl.CLAMP_TO_EDGE)
      this.brushes = { stack, framebuffer: gl.createFramebuffer()!, scratch: createTarget(gl, width, height, gl.R8), width, height }
    }
    const { stack, framebuffer, width, height } = this.brushes
    const strokes = mask.strokes ?? []
    let painted = this.painted.get(mask.id)
    if (!painted) {
      // Reuse the layer of a mask that was deleted.
      for (const [id, { base }] of this.painted) {
        if (inUse.has(id)) continue
        deleteTarget(gl, base)
        this.painted.delete(id)
      }
      const taken = new Set([...this.painted.values()].map(({ layer }) => layer))
      let layer = 0
      while (taken.has(layer)) layer++
      painted = { layer, base: createTarget(gl, width, height, gl.R8), baseStrokes: [], strokes: null }
      this.startMask(mask, painted.base)
      this.painted.set(mask.id, painted)
    }
    if (painted.strokes === strokes) return painted.layer

    const settled = strokes.slice(0, -1)
    if (painted.baseStrokes.length > settled.length || painted.baseStrokes.some((stroke, i) => stroke !== settled[i])) {
      painted.baseStrokes = []
      this.startMask(mask, painted.base)
    }
    for (const stroke of settled.slice(painted.baseStrokes.length)) this.paintStroke(stroke, painted.base.framebuffer)
    painted.baseStrokes = settled

    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer)
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, stack, 0, painted.layer)
    gl.viewport(0, 0, width, height)
    this.copyPass.use()
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, painted.base.texture)
    gl.uniform1i(this.copyPass.at('uImage'), 0)
    this.copyPass.draw()
    const newest = strokes.at(-1)
    if (newest) this.paintStroke(newest, framebuffer)
    painted.strokes = strokes
    return painted.layer
  }

  /** The average color around a point of the finished photo, before white balance. */
  sample(settings: DevelopSettings, u: number, v: number): [number, number, number] {
    this.heal(settings.spots)
    const [width, height] = outputSize(this.width, this.height, settings.geometry)
    const size = 8
    const pixels = this.readLinear(settings, size, size, { x: size / 2 - u * width, y: size / 2 - v * height, width, height })
    const sum = [0, 0, 0]
    for (let i = 0; i < pixels.length; i++) if (i % 4 < 3) sum[i % 4]! += pixels[i]!
    return sum.map((value) => value / (size * size)) as [number, number, number]
  }

  private develop(slot: string, target: Target | null, settings: DevelopSettings, targetWidth: number, targetHeight: number, view: Viewport, overlay: Overlay = {}): void {
    const { gl, developPass: pass } = this
    if (!this.photo || !this.blur) return
    this.heal(settings.spots)
    const masks = settings.masks.filter(({ area }) => !area || areaOf(area)).slice(0, MAX_MASKS)
    const ids = new Set(masks.map(({ id }) => id))
    const layers = masks.map((mask) => (mask.kind === 'brush' ? this.paint(mask, ids) : 0))
    const resolved = this.resolve(slot, settings, targetWidth, targetHeight, view)
    const bake = JSON.stringify(settings.curves)
    if (bake !== this.bakedCurves) {
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, this.curves)
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, LUT_SIZE, 1, gl.RGBA, gl.FLOAT, bakeCurves(settings.curves))
      this.bakedCurves = bake
    }
    pass.use()
    ;[this.photo, this.blur.texture, this.curves, resolved.texture].forEach((texture, unit) => {
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.bindTexture(gl.TEXTURE_2D, texture)
    })
    gl.uniform1i(pass.at('uPhoto'), 0)
    gl.uniform1i(pass.at('uBlur'), 1)
    gl.uniform1i(pass.at('uCurves'), 2)
    gl.uniform1i(pass.at('uResolved'), 3)
    // Every sampler needs a unit of its own, even when nothing is painted.
    gl.activeTexture(gl.TEXTURE4)
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.brushes?.stack ?? null)
    gl.uniform1i(pass.at('uBrushes'), 4)

    const { grading } = settings
    this.placePhoto(pass, settings, targetWidth, targetHeight, view)
    gl.uniform2f(pass.at('uSize'), targetWidth, targetHeight)
    gl.uniform1f(pass.at('uPad'), PAD)
    gl.uniform3f(pass.at('uBackground'), BACKGROUND, BACKGROUND, BACKGROUND)

    const gain = this.baseGain * 2 ** settings.exposure
    gl.uniformMatrix3fv(pass.at('uWhiteBalance'), true, whiteBalanceMatrix(settings.temp, settings.tint))
    gl.uniform1f(pass.at('uBaseGain'), this.baseGain)
    gl.uniform1f(pass.at('uBaseContrast'), this.baseContrast)
    gl.uniform1f(pass.at('uGain'), gain)
    gl.uniform1f(pass.at('uBrightest'), this.brightest)
    const amounts: [string, number][] = [
      ['uHighlights', settings.highlights],
      ['uShadows', settings.shadows],
      ['uWhites', settings.whites],
      ['uBlacks', settings.blacks],
      ['uContrast', settings.contrast],
      ['uClarity', settings.clarity],
      ['uTexture', settings.texture],
      ['uDehaze', settings.dehaze],
      ['uGrain', settings.grain],
      ['uGrainSize', settings.grainSize],
      ['uSharpen', settings.sharpen],
      ['uVibrance', settings.vibrance],
      ['uSaturation', settings.saturation],
      ['uVignette', settings.vignette],
      ['uBlending', grading.blending],
      ['uBalance', grading.balance]
    ]
    for (const [name, value] of amounts) gl.uniform1f(pass.at(name), value / 100)

    const mixer = MIXER_BANDS.flatMap((band) => {
      const { h, s, l } = settings.mixer[band]
      return [h / 100, s / 100, l / 100]
    })
    const wheels = [grading.shadows, grading.midtones, grading.highlights, grading.global]
    gl.uniform1i(pass.at('uUseMixer'), Number(mixer.some((value) => value !== 0)))
    gl.uniform3fv(pass.at('uMixer'), mixer)
    gl.uniform1i(pass.at('uUseGrading'), Number(wheels.some((wheel) => wheel.sat !== 0 || wheel.lum !== 0)))
    gl.uniform3fv(pass.at('uTint'), wheels.flatMap((wheel) => wheelTint(wheel.hue, wheel.sat)))
    gl.uniform1fv(pass.at('uLift'), wheels.map((wheel) => wheel.lum / 100))

    gl.uniform1i(pass.at('uMaskCount'), masks.length)
    gl.uniform1i(pass.at('uShowMask'), masks.findIndex((mask) => mask.id === overlay.mask))
    gl.uniform1i(pass.at('uShowClipping'), Number(overlay.clipping ?? false))
    if (masks.length > 0) {
      gl.uniform4fv(pass.at('uMaskShape'), masks.flatMap((mask) => [mask.x, mask.y, mask.x2, mask.y2]))
      const kinds = { linear: 0, radial: 1, brush: 2 }
      gl.uniform4fv(pass.at('uMaskKind'), masks.flatMap((mask, i) => [kinds[mask.kind], mask.feather / 100, Number(mask.invert), layers[i]!]))
      gl.uniform4fv(
        pass.at('uMaskTone'),
        masks.flatMap(({ look }) => [look.exposure, look.contrast / 100, look.highlights / 100, look.shadows / 100])
      )
      gl.uniform2fv(pass.at('uMaskExtra'), masks.flatMap(({ look }) => [look.saturation / 100, look.clarity / 100]))
      gl.uniform3fv(
        pass.at('uMaskWarmth'),
        masks.flatMap(({ look }) => {
          const m = whiteBalanceMatrix(look.temp, look.tint)
          return [0, 3, 6].map((row) => Math.log2(m[row]! + m[row + 1]! + m[row + 2]!))
        })
      )
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, target?.framebuffer ?? null)
    gl.viewport(0, 0, targetWidth, targetHeight)
    pass.draw()
  }

  /** Draws to the canvas. */
  show(settings: DevelopSettings, view: Viewport, overlay: Overlay = {}): void {
    this.develop('screen', null, settings, this.canvas.width, this.canvas.height, view, overlay)
  }

  /** Draws the whole finished photo off screen and returns its pixels. */
  renderPixels(settings: DevelopSettings, longEdge = Infinity): ImageData {
    const { gl } = this
    const [fullWidth, fullHeight] = outputSize(this.width, this.height, settings.geometry)
    const scale = Math.min(1, longEdge / Math.max(fullWidth, fullHeight))
    const width = Math.max(1, Math.round(fullWidth * scale))
    const height = Math.max(1, Math.round(fullHeight * scale))
    const pixels = new Uint8ClampedArray(width * height * 4)
    // Small previews run on every slider move, so they keep their first pass.
    const small = Math.max(width, height) <= TILE
    for (let top = 0; top < height; top += TILE) {
      for (let left = 0; left < width; left += TILE) {
        const w = Math.min(TILE, width - left)
        const h = Math.min(TILE, height - top)
        const target = createTarget(gl, w, h, gl.RGBA8)
        // WebGL counts rows from the bottom; a negative height flips them for us.
        this.develop(small ? 'small' : 'tile', target, settings, w, h, { x: -left, y: top + h, width, height: -height })
        gl.pixelStorei(gl.PACK_ROW_LENGTH, width)
        gl.pixelStorei(gl.PACK_SKIP_PIXELS, left)
        gl.pixelStorei(gl.PACK_SKIP_ROWS, top)
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(pixels.buffer))
        gl.pixelStorei(gl.PACK_ROW_LENGTH, 0)
        gl.pixelStorei(gl.PACK_SKIP_PIXELS, 0)
        gl.pixelStorei(gl.PACK_SKIP_ROWS, 0)
        deleteTarget(gl, target)
      }
    }
    return new ImageData(pixels, width, height)
  }
}
