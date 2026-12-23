// Draws the document on screen with WebGL2.
//
// Each layer lives on the graphics card as a texture. To draw, we start with an
// empty image and add layers from the bottom up. A shader can't read the image
// it is writing to, so there are two images ("ping-pong"): read A and write B,
// then read B and write A. Only the visible screen area is worked out, so speed
// depends on the window size and number of layers, not on the photo size.
import { BLEND_MODES } from "../pixels/blend.ts";
import { intersect, union } from "../model/types.ts";
import type { Bytes, DocState, Rect } from "../model/types.ts";
import { inverseQuadMatrix, resample } from "../pixels/transform.ts";
import type { Quad, Resampler } from "../pixels/transform.ts";
import { makeGpuResampler } from "./resample.ts";
import { LAYER_FRAGMENT, PRESENT_FRAGMENT, VERTEX } from "./shaders.ts";

export interface View { zoom: number; panX: number; panY: number }

/** A layer in the middle of a transform: draw this picture on these corners instead. */
export interface Warp { pixels: Bytes; mask: Bytes | null; w: number; h: number; quad: Quad }

interface CachedTexture { tex: WebGLTexture; w: number; h: number; channels: 1 | 4; dirty: Rect | null; mipsStale: boolean }
interface Program { id: WebGLProgram; at(name: string): WebGLUniformLocation | null }

export class Compositor {
  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGL2RenderingContext;
  private layerProgram!: Program;
  private presentProgram!: Program;
  private targets: { fbo: WebGLFramebuffer; tex: WebGLTexture }[] = [];
  private targetSize = "";
  private result = 0; // which of the two targets holds the finished image
  private float = false;
  private blank!: WebGLTexture;
  // Keyed by the pixel buffer itself: a new buffer means a new texture.
  private textures = new Map<Bytes, CachedTexture>();
  private lost = false;
  private gpuResample!: Resampler;

  constructor(canvas: HTMLCanvasElement, onRestored: () => void) {
    this.canvas = canvas;
    const gl = canvas.getContext("webgl2", { alpha: false, antialias: false });
    if (!gl) throw new Error("This computer's graphics driver doesn't support WebGL2.");
    this.gl = gl;
    this.init();
    // Windows can reset the graphics card (sleep, driver update). Rebuild after that.
    canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); this.lost = true; });
    canvas.addEventListener("webglcontextrestored", () => { this.lost = false; this.init(); onRestored(); });
  }

  /** Largest image side the graphics card can hold. */
  get maxSide(): number { return this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE) as number; }

  private init(): void {
    const gl = this.gl;
    this.textures.clear();
    this.targets = [];
    this.targetSize = "";
    // 16-bit targets avoid visible banding when many layers are stacked.
    this.float = gl.getExtension("EXT_color_buffer_float") !== null;
    this.layerProgram = this.compile(LAYER_FRAGMENT);
    this.presentProgram = this.compile(PRESENT_FRAGMENT);
    this.gpuResample = makeGpuResampler(gl, (f) => this.compile(f));
    this.blank = this.newTexture(gl.NEAREST, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
    gl.bindVertexArray(gl.createVertexArray());
  }

  private compile(fragment: string): Program {
    const gl = this.gl, id = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, source);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(`Shader error: ${gl.getShaderInfoLog(s)}`);
      gl.attachShader(id, s);
    }
    gl.linkProgram(id);
    if (!gl.getProgramParameter(id, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(`Shader error: ${gl.getProgramInfoLog(id)}`);
    const found = new Map<string, WebGLUniformLocation | null>();
    return { id, at: (n) => { if (!found.has(n)) found.set(n, gl.getUniformLocation(id, n)); return found.get(n)!; } };
  }

  private newTexture(min: number, mag: number): WebGLTexture {
    const gl = this.gl, tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, min);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, mag);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  /** Redraws a transformed layer, on the CPU if the graphics card can't. */
  readonly resample: Resampler = (...args) => {
    if (!this.lost) try { return this.gpuResample(...args); } catch { /* use the slower way below */ }
    return resample(...args);
  };

  /** Note that part of a buffer changed. It is uploaded at the next draw. */
  markDirty(buffer: Bytes, area: Rect): void {
    const t = this.textures.get(buffer);
    if (t) t.dirty = t.dirty ? union(t.dirty, area) : area;
  }

  private textureFor(buffer: Bytes, w: number, h: number, channels: 1 | 4, mips: boolean): WebGLTexture {
    const gl = this.gl;
    let t = this.textures.get(buffer);
    if (!t) {
      // Zoomed in shows crisp pixels (NEAREST). Zoomed out uses mipmaps, which
      // are smaller averaged copies that stop fine detail from shimmering.
      const tex = this.newTexture(mips ? gl.LINEAR_MIPMAP_LINEAR : gl.NEAREST, gl.NEAREST);
      gl.texStorage2D(gl.TEXTURE_2D, mips ? 1 + Math.floor(Math.log2(Math.max(w, h))) : 1, channels === 4 ? gl.RGBA8 : gl.R8, w, h);
      t = { tex, w, h, channels, dirty: { x: 0, y: 0, w, h }, mipsStale: false };
      this.textures.set(buffer, t);
    }
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    if (t.dirty) {
      const r = intersect(t.dirty, { x: 0, y: 0, w, h });
      t.dirty = null;
      if (r.w && r.h) {
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        // Averaging is only correct if clear pixels carry no colour, so the
        // browser multiplies colour by alpha during the upload.
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, channels === 4);
        gl.pixelStorei(gl.UNPACK_ROW_LENGTH, w);
        gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, r.x);
        gl.pixelStorei(gl.UNPACK_SKIP_ROWS, r.y);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, r.x, r.y, r.w, r.h, channels === 4 ? gl.RGBA : gl.RED, gl.UNSIGNED_BYTE, buffer);
        for (const p of [gl.UNPACK_ROW_LENGTH, gl.UNPACK_SKIP_PIXELS, gl.UNPACK_SKIP_ROWS]) gl.pixelStorei(p, 0);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        t.mipsStale = mips;
      }
    }
    if (t.mipsStale) { gl.generateMipmap(gl.TEXTURE_2D); t.mipsStale = false; }
    return t.tex;
  }

  /** Free textures whose buffers are no longer in the document. */
  private prune(doc: DocState, warps: Map<number, Warp>): void {
    const used = new Set<Bytes | null>([doc.selection, ...[...warps.values()].flatMap((l) => [l.pixels, l.mask]), ...doc.layers.flatMap((l) => [l.pixels, l.mask])]);
    for (const [buffer, t] of this.textures) {
      if (!used.has(buffer)) { this.gl.deleteTexture(t.tex); this.textures.delete(buffer); }
    }
  }

  private resizeTargets(): void {
    const gl = this.gl, { width, height } = this.canvas, size = `${width}x${height}`;
    if (size === this.targetSize) return;
    this.targetSize = size;
    for (const t of this.targets) { gl.deleteFramebuffer(t.fbo); gl.deleteTexture(t.tex); }
    this.targets = [0, 1].map(() => {
      const tex = this.newTexture(gl.NEAREST, gl.NEAREST), fbo = gl.createFramebuffer();
      gl.texStorage2D(gl.TEXTURE_2D, 1, this.float ? gl.RGBA16F : gl.RGBA8, width, height);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      return { fbo, tex };
    });
  }

  private use(p: Program, doc: DocState, view: View): void {
    const gl = this.gl;
    gl.useProgram(p.id);
    gl.uniform2f(p.at("uScreen"), this.canvas.width, this.canvas.height);
    gl.uniform2f(p.at("uPan"), view.panX, view.panY);
    gl.uniform1f(p.at("uZoom"), view.zoom);
    gl.uniform2f(p.at("uDocSize"), doc.width, doc.height);
  }

  private bind(p: Program, unit: number, name: string, tex: WebGLTexture): void {
    this.gl.activeTexture(this.gl.TEXTURE0 + unit);
    this.gl.bindTexture(this.gl.TEXTURE_2D, tex);
    this.gl.uniform1i(p.at(name), unit);
  }

  /** Combines all visible layers. Call when the image, view or window changed. */
  composite(doc: DocState, view: View, warps: Map<number, Warp> = new Map()): void {
    if (this.lost) return;
    const gl = this.gl, p = this.layerProgram;
    this.prune(doc, warps);
    this.resizeTargets();
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.targets[0].fbo);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.result = 0;
    this.use(p, doc, view);
    for (const l of doc.layers) {
      if (!l.visible || l.opacity <= 0) continue;
      const warp = warps.get(l.id), from = warp ?? l;
      const masked = from.mask !== null && l.maskEnabled;
      gl.activeTexture(gl.TEXTURE0);
      const pixels = this.textureFor(from.pixels, from.w, from.h, 4, true);
      // Crisp squares when zoomed in on pixels, smooth while a layer is being stretched.
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, warp ? gl.LINEAR : gl.NEAREST);
      const mask = masked ? this.textureFor(from.mask!, from.w, from.h, 1, true) : this.blank;
      const next = 1 - this.result;
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.targets[next].fbo);
      this.bind(p, 0, "uBelow", this.targets[this.result].tex);
      this.bind(p, 1, "uLayer", pixels);
      this.bind(p, 2, "uMask", mask);
      gl.uniform4f(p.at("uRect"), l.x, l.y, l.w, l.h);
      gl.uniform1i(p.at("uWarped"), warp ? 1 : 0);
      if (warp) {
        const m = inverseQuadMatrix(warp.quad, warp.w, warp.h);
        // To 0..1 across the picture. The last argument order is column by column.
        for (let k = 0; k < 3; k++) { m[k] /= warp.w; m[3 + k] /= warp.h; }
        gl.uniformMatrix3fv(p.at("uToLayer"), false, [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]]);
      }
      gl.uniform1f(p.at("uOpacity"), l.opacity);
      gl.uniform1i(p.at("uHasMask"), masked ? 1 : 0);
      gl.uniform1i(p.at("uMode"), BLEND_MODES.indexOf(l.blend));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      this.result = next;
    }
  }

  /** Shows the last composite. Cheap, so the selection outline can animate. */
  present(doc: DocState, view: View, seconds: number): void {
    if (this.lost || !this.targets.length) return;
    const gl = this.gl, p = this.presentProgram;
    gl.activeTexture(gl.TEXTURE0);
    const selection = doc.selection ? this.textureFor(doc.selection, doc.width, doc.height, 1, false) : this.blank;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    this.use(p, doc, view);
    this.bind(p, 0, "uImage", this.targets[this.result].tex);
    this.bind(p, 1, "uSelection", selection);
    gl.uniform1i(p.at("uHasSelection"), doc.selection ? 1 : 0);
    gl.uniform1f(p.at("uTime"), seconds);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** The last composite as RGBA bytes, top row first. Used by the GPU check page. */
  readBack(): Bytes {
    const gl = this.gl, { width: w, height: h } = this.canvas;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.targets[this.result].fbo);
    const raw = new Float32Array(w * h * 4);
    if (this.float) gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, raw);
    else {
      const b = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, b);
      for (let i = 0; i < b.length; i++) raw[i] = b[i] / 255;
    }
    const out = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = ((h - 1 - y) * w + x) * 4, o = (y * w + x) * 4, a = raw[i + 3];
      if (a > 0) for (let k = 0; k < 3; k++) out[o + k] = (raw[i + k] / a) * 255;
      out[o + 3] = a * 255;
    }
    return out;
  }

  dispose(): void { this.gl.getExtension("WEBGL_lose_context")?.loseContext(); }
}
