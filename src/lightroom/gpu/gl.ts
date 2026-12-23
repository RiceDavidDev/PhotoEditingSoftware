/** Small helpers that hide WebGL2's repetitive setup. */

export function createContext(canvas: HTMLCanvasElement | OffscreenCanvas): WebGL2RenderingContext {
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, preserveDrawingBuffer: false }) as WebGL2RenderingContext | null
  if (!gl) throw new Error('This computer’s graphics driver does not support WebGL 2, which the editor needs.')
  // Lets us draw into floating-point textures.
  if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('This graphics driver can’t draw high-precision images.')
  return gl
}

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)!
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
    throw new Error(`Shader failed to compile: ${gl.getShaderInfoLog(shader)}`)
  }
  return shader
}

/** Covers the canvas with one big triangle; uv is (0,0) at the bottom left. */
const FULLSCREEN = `#version 300 es
out vec2 uv;
void main() {
  uv = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
}`

export class Program {
  private readonly program: WebGLProgram
  private readonly locations = new Map<string, WebGLUniformLocation | null>()

  constructor(private readonly gl: WebGL2RenderingContext, fragment: string) {
    this.program = gl.createProgram()!
    gl.attachShader(this.program, compile(gl, gl.VERTEX_SHADER, FULLSCREEN))
    gl.attachShader(this.program, compile(gl, gl.FRAGMENT_SHADER, fragment))
    gl.linkProgram(this.program)
    if (!gl.getProgramParameter(this.program, gl.LINK_STATUS) && !gl.isContextLost()) {
      throw new Error(`Shader failed to link: ${gl.getProgramInfoLog(this.program)}`)
    }
  }

  use(): void {
    this.gl.useProgram(this.program)
  }

  at(name: string): WebGLUniformLocation | null {
    if (!this.locations.has(name)) this.locations.set(name, this.gl.getUniformLocation(this.program, name))
    return this.locations.get(name)!
  }

  /** Runs the shader for every pixel of the current target. */
  draw(): void {
    this.gl.drawArrays(this.gl.TRIANGLES, 0, 3)
  }
}

export function createTexture(gl: WebGL2RenderingContext, minFilter: number = gl.LINEAR): WebGLTexture {
  const texture = gl.createTexture()!
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, minFilter)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  return texture
}

export interface Target {
  texture: WebGLTexture
  framebuffer: WebGLFramebuffer
  width: number
  height: number
}

/** A texture that shaders can draw into. */
export function createTarget(gl: WebGL2RenderingContext, width: number, height: number, format: number): Target {
  const texture = createTexture(gl)
  gl.texStorage2D(gl.TEXTURE_2D, 1, format, width, height)
  const framebuffer = gl.createFramebuffer()!
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer)
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
  return { texture, framebuffer, width, height }
}

export function deleteTarget(gl: WebGL2RenderingContext, target: Target): void {
  gl.deleteFramebuffer(target.framebuffer)
  gl.deleteTexture(target.texture)
}
