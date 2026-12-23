// The graphics card version of resample() in pixels/transform.ts. Same steps and
// formulas, but thousands of pixels at once: a 24 megapixel rotation takes a
// fraction of a second and not many seconds.
import type { Resampler } from "../pixels/transform.ts";
import { prepare } from "../pixels/transform.ts";

const FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uSource;
uniform vec3 uRowX, uRowY, uRowK; // matrix from the new picture back to the old one
uniform vec2 uSize;               // old picture size
uniform bool uMask;
out vec4 result;

vec4 at(ivec2 p) {
  vec4 t = texelFetch(uSource, clamp(p, ivec2(0), textureSize(uSource, 0) - 1), 0);
  return uMask ? vec4(t.r) : vec4(t.rgb * t.a, t.a);
}
vec4 cubic(float t) {
  float t2 = t * t, t3 = t2 * t;
  return vec4(-t3 + 2.0 * t2 - t, 3.0 * t3 - 5.0 * t2 + 2.0, -3.0 * t3 + 4.0 * t2 + t, t3 - t2) * 0.5;
}
vec4 bicubic(vec2 p) {
  p -= 0.5;
  // Snap positions that are a pixel centre apart from rounding, to copy exactly.
  vec2 near = floor(p + 0.5);
  if (all(lessThan(abs(p - near), vec2(0.002)))) return at(ivec2(near));
  vec2 base = floor(p);
  vec4 x = cubic(p.x - base.x), y = cubic(p.y - base.y), sum = vec4(0.0);
  for (int j = 0; j < 4; j++) for (int i = 0; i < 4; i++) sum += at(ivec2(base) + ivec2(i - 1, j - 1)) * x[i] * y[j];
  return sum;
}
vec4 bilinear(vec2 p) {
  p -= 0.5;
  vec2 base = floor(p), f = p - base;
  ivec2 b = ivec2(base);
  return mix(mix(at(b), at(b + ivec2(1, 0)), f.x), mix(at(b + ivec2(0, 1)), at(b + ivec2(1, 1)), f.x), f.y);
}
void main() {
  vec3 p = vec3(gl_FragCoord.xy, 1.0);
  float k = dot(uRowK, p);
  result = vec4(0.0);
  if (k <= 0.0) return;
  vec2 uv = vec2(dot(uRowX, p), dot(uRowY, p)) / k;
  vec2 stepX = (vec2(uRowX.x, uRowY.x) - uRowK.x * uv) / k, stepY = (vec2(uRowX.y, uRowY.y) - uRowK.y * uv) / k;
  float cover = 1.0;
  if (!uMask) {
    vec2 g = vec2(length(vec2(stepX.x, stepY.x)), length(vec2(stepX.y, stepY.y)));
    vec2 a = clamp(uv / g + 0.5, 0.0, 1.0), b = clamp((uSize - uv) / g + 0.5, 0.0, 1.0);
    cover = a.x * a.y * b.x * b.y;
    if (cover <= 0.001) return;
    if (cover > 0.998) cover = 1.0;
  }
  int n = min(8, int(ceil(max(length(stepX), length(stepY)) - 0.0001)));
  vec4 c = vec4(0.0);
  if (n <= 1) c = bicubic(uv);
  else {
    for (int j = 0; j < n; j++) for (int i = 0; i < n; i++) {
      vec2 o = (vec2(i, j) + 0.5) / float(n) - 0.5;
      c += bilinear(uv + stepX * o.x + stepY * o.y);
    }
    c /= float(n * n);
  }
  if (uMask) result = vec4(clamp(c.r, 0.0, 1.0));
  else if (c.a > 0.0) result = vec4(clamp(c.rgb / c.a, 0.0, 1.0), clamp(c.a, 0.0, 1.0) * cover);
}`;

type Compile = (fragment: string) => { id: WebGLProgram; at(name: string): WebGLUniformLocation | null };

/** Throws if the graphics card can't do it, for example when it is out of memory. */
export function makeGpuResampler(gl: WebGL2RenderingContext, compile: Compile): Resampler {
  const p = compile(FRAGMENT);
  return (src, w, h, channels, quad, area) => {
    const { data, dw, dh, sw, sh, m } = prepare(src, w, h, channels, quad);
    while (gl.getError() !== gl.NO_ERROR && !gl.isContextLost()); // clear old errors
    const texture = () => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      return t;
    };
    gl.activeTexture(gl.TEXTURE0);
    const target = texture();
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, area.w, area.h);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
    const source = texture();
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, channels === 4 ? gl.RGBA8 : gl.R8, dw, dh, 0, channels === 4 ? gl.RGBA : gl.RED, gl.UNSIGNED_BYTE, data);

    gl.useProgram(p.id);
    gl.viewport(0, 0, area.w, area.h);
    gl.uniform1i(p.at("uSource"), 0);
    gl.uniform1i(p.at("uMask"), channels === 1 ? 1 : 0);
    gl.uniform2f(p.at("uSize"), sw, sh);
    // Measure from the corner of the new picture: smaller numbers are more exact.
    ["uRowX", "uRowY", "uRowK"].forEach((name, r) => gl.uniform3f(p.at(name), m[r * 3], m[r * 3 + 1], m[r * 3] * area.x + m[r * 3 + 1] * area.y + m[r * 3 + 2]));
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    const rgba = new Uint8ClampedArray(area.w * area.h * 4);
    gl.readPixels(0, 0, area.w, area.h, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    const failed = gl.isContextLost() || gl.getError() !== gl.NO_ERROR;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fbo);
    gl.deleteTexture(target);
    gl.deleteTexture(source);
    if (failed) throw new Error("The graphics card could not redraw this layer.");
    if (channels === 4) return rgba;
    const mask = new Uint8ClampedArray(area.w * area.h);
    for (let i = 0; i < mask.length; i++) mask[i] = rgba[i * 4];
    return mask;
  };
}
