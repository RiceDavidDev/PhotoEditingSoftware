import { MIXER_BANDS, type DevelopSettings } from '@shared/types'
import type { Source } from '../image/decode'
import { wheelTint, whiteBalanceMatrix } from './color'
import { bakeCurves, LUT_SIZE } from './curve'
import { outputSize, outputToSource } from './geometry'
import { createContext, createTarget, createTexture, deleteTarget, Program, type Target } from './gl'
import { BLUR_SHADER, DEVELOP_SHADER, LUMA_SHADER } from './shaders'

/** Which part of the finished photo a canvas shows, in canvas pixels. */
export interface Viewport {
  x: number
  y: number
  width: number
  height: number
}

const BACKGROUND = 0x1c / 255

/** Holds one photo on the graphics card and draws it with any settings. */
export class DevelopRenderer {
  readonly maxSize: number
  private readonly gl: WebGL2RenderingContext
  private readonly lumaPass: Program
  private readonly blurPass: Program
  private readonly developPass: Program
  private readonly curves: WebGLTexture
  private bakedCurves = ''
  private photo: WebGLTexture | null = null
  private blur: Target | null = null
  private width = 0
  private height = 0
  private baseGain = 1
  private baseContrast = 0

  constructor(private readonly canvas: HTMLCanvasElement | OffscreenCanvas) {
    const gl = (this.gl = createContext(canvas))
    this.maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number
    this.lumaPass = new Program(gl, LUMA_SHADER)
    this.blurPass = new Program(gl, BLUR_SHADER)
    this.developPass = new Program(gl, DEVELOP_SHADER)
    this.curves = createTexture(gl)
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, LUT_SIZE, 1)
  }

  get hasPhoto(): boolean {
    return this.photo !== null
  }

  /** Copies a decoded photo to the graphics card. The source can be freed afterwards. */
  load(source: Source): void {
    const { gl } = this
    this.unload()
    this.width = source.width
    this.height = source.height
    const photo = createTexture(gl, gl.LINEAR_MIPMAP_LINEAR)
    const levels = Math.floor(Math.log2(Math.max(source.width, source.height))) + 1
    if (source.kind === 'bitmap') {
      this.baseGain = 1
      this.baseContrast = 0
      // This format makes the GPU convert sRGB to linear light on every read.
      gl.texStorage2D(gl.TEXTURE_2D, levels, gl.SRGB8_ALPHA8, source.width, source.height)
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source.bitmap)
    } else {
      this.baseGain = source.baseGain
      this.baseContrast = 0.4
      gl.texStorage2D(gl.TEXTURE_2D, levels, gl.RGBA16F, source.width, source.height)
      // Upload in strips so a large RAW file doesn't need a second full-size copy.
      const rows = 256
      const strip = new Float32Array(source.width * rows * 4).fill(1)
      for (let y = 0; y < source.height; y += rows) {
        const count = Math.min(rows, source.height - y)
        let from = y * source.width * 3
        for (let to = 0; to < source.width * count * 4; to += 4, from += 3) {
          strip[to] = source.pixels[from]! / 65535
          strip[to + 1] = source.pixels[from + 1]! / 65535
          strip[to + 2] = source.pixels[from + 2]! / 65535
        }
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y, source.width, count, gl.RGBA, gl.FLOAT, strip)
      }
    }
    gl.generateMipmap(gl.TEXTURE_2D)
    this.photo = photo
    this.blur = this.makeBlur(photo)
  }

  unload(): void {
    if (this.photo) this.gl.deleteTexture(this.photo)
    if (this.blur) deleteTarget(this.gl, this.blur)
    this.photo = this.blur = null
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
    const first = createTarget(gl, w, h, gl.R16F)
    const second = createTarget(gl, w, h, gl.R16F)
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

  private develop(settings: DevelopSettings, targetWidth: number, targetHeight: number, view: Viewport): void {
    const { gl, developPass: pass } = this
    if (!this.photo || !this.blur) return
    const bake = JSON.stringify(settings.curves)
    if (bake !== this.bakedCurves) {
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, this.curves)
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, LUT_SIZE, 1, gl.RGBA, gl.FLOAT, bakeCurves(settings.curves))
      this.bakedCurves = bake
    }
    pass.use()
    ;[this.photo, this.blur.texture, this.curves].forEach((texture, unit) => {
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.bindTexture(gl.TEXTURE_2D, texture)
    })
    gl.uniform1i(pass.at('uPhoto'), 0)
    gl.uniform1i(pass.at('uBlur'), 1)
    gl.uniform1i(pass.at('uCurves'), 2)

    const { geometry, grading } = settings
    const toSource = outputToSource(this.width, this.height, geometry)
    gl.uniform4f(pass.at('uView'), targetWidth / view.width, targetHeight / view.height, -view.x / view.width, -view.y / view.height)
    gl.uniform3fv(pass.at('uToSourceX'), toSource.slice(0, 3))
    gl.uniform3fv(pass.at('uToSourceY'), toSource.slice(3))
    gl.uniform2f(pass.at('uTexel'), 1 / this.width, 1 / this.height)
    gl.uniform1f(pass.at('uPixelScale'), view.width / outputSize(this.width, this.height, geometry)[0])
    gl.uniform3f(pass.at('uBackground'), BACKGROUND, BACKGROUND, BACKGROUND)

    const gain = this.baseGain * 2 ** settings.exposure
    const highlights = settings.highlights / 100
    gl.uniformMatrix3fv(pass.at('uWhiteBalance'), true, whiteBalanceMatrix(settings.temp, settings.tint))
    gl.uniform1f(pass.at('uBaseGain'), this.baseGain)
    gl.uniform1f(pass.at('uBaseContrast'), this.baseContrast)
    gl.uniform1f(pass.at('uGain'), gain)
    gl.uniform1f(pass.at('uWhitePoint'), Math.max(1, gain * 2 ** (highlights * 1.4)))
    const amounts: [string, number][] = [
      ['uHighlights', settings.highlights],
      ['uShadows', settings.shadows],
      ['uWhites', settings.whites],
      ['uBlacks', settings.blacks],
      ['uContrast', settings.contrast],
      ['uClarity', settings.clarity],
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
    gl.viewport(0, 0, targetWidth, targetHeight)
    pass.draw()
  }

  /** Draws to the canvas. */
  show(settings: DevelopSettings, view: Viewport): void {
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, null)
    this.develop(settings, this.canvas.width, this.canvas.height, view)
  }

  /** Draws the whole finished photo off screen and returns its pixels. */
  renderPixels(settings: DevelopSettings, longEdge = Infinity): ImageData {
    const { gl } = this
    const [fullWidth, fullHeight] = outputSize(this.width, this.height, settings.geometry)
    const scale = Math.min(1, longEdge / Math.max(fullWidth, fullHeight))
    const width = Math.max(1, Math.round(fullWidth * scale))
    const height = Math.max(1, Math.round(fullHeight * scale))
    const target = createTarget(gl, width, height, gl.RGBA8)
    // WebGL counts rows from the bottom; a negative height flips them for us.
    this.develop(settings, width, height, { x: 0, y: height, width, height: -height })
    const pixels = new Uint8ClampedArray(width * height * 4)
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(pixels.buffer))
    deleteTarget(gl, target)
    return new ImageData(pixels, width, height)
  }
}
