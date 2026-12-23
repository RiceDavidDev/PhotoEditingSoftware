// The small programs that run on the graphics card, once per screen pixel.
import { BLEND_MODES } from "../pixels/blend.ts";
import type { BlendMode } from "../pixels/blend.ts";

/** One big triangle that covers the whole screen. */
export const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  gl_Position = vec4(p, 0.0, 1.0);
}`;

// Shared by both programs. OpenGL counts rows from the bottom, images from the top.
const VIEW = `
uniform vec2 uScreen;  // canvas size in screen pixels
uniform vec2 uPan;     // screen position of the image's top-left corner
uniform float uZoom;   // screen pixels per image pixel
vec2 docAt(vec2 frag) { return (vec2(frag.x, uScreen.y - frag.y) - uPan) / uZoom; }
`;

/** Same formulas as pixels/blend.ts. b = backdrop, s = source. */
const FORMULAS: Record<BlendMode, string> = {
  normal: "s",
  darken: "min(b, s)",
  multiply: "b * s",
  "color-burn": "each(b, s, burn)",
  "linear-burn": "clamp(b + s - 1.0, 0.0, 1.0)",
  lighten: "max(b, s)",
  screen: "b + s - b * s",
  "color-dodge": "each(b, s, dodge)",
  "linear-dodge": "min(b + s, 1.0)",
  overlay: "each(s, b, hard)",
  "soft-light": "each(b, s, soft)",
  "hard-light": "each(b, s, hard)",
  "vivid-light": "each(b, s, vivid)",
  "linear-light": "clamp(b + 2.0 * s - 1.0, 0.0, 1.0)",
  "pin-light": "each(b, s, pin)",
  "hard-mix": "step(vec3(0.9999), b + s)",
  difference: "abs(b - s)",
  exclusion: "b + s - 2.0 * b * s",
  subtract: "max(b - s, 0.0)",
  divide: "each(b, s, divide)",
  hue: "setLum(setSat(s, sat(b)), lum(b))",
  saturation: "setLum(setSat(b, sat(s)), lum(b))",
  color: "setLum(s, lum(b))",
  luminosity: "setLum(b, lum(s))",
};

// GLSL can't pass a function as an argument, so each(b, s, f) is written out.
const expand = (f: string) =>
  f.replace(/^each\((\w), (\w), (\w+)\)$/, (_m, b, s, fn) => `vec3(${["r", "g", "b"].map((c) => `${fn}(${b}.${c}, ${s}.${c})`).join(", ")})`);

/** Draws one layer over the result so far. */
export const LAYER_FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D uBelow, uLayer, uMask;
uniform vec4 uRect;      // layer x, y, width, height on the canvas
uniform vec2 uDocSize;
uniform float uOpacity;
uniform bool uHasMask;
uniform int uMode;
uniform bool uWarped;     // being resized or rotated right now
uniform mat3 uToLayer;    // canvas position to layer position, when warped
out vec4 result;
${VIEW}
float burn(float b, float s) { return b >= 1.0 ? 1.0 : s <= 0.0 ? 0.0 : 1.0 - min(1.0, (1.0 - b) / s); }
float dodge(float b, float s) { return b <= 0.0 ? 0.0 : s >= 1.0 ? 1.0 : min(1.0, b / (1.0 - s)); }
float hard(float b, float s) { return s <= 0.5 ? 2.0 * b * s : 1.0 - 2.0 * (1.0 - b) * (1.0 - s); }
float soft(float b, float s) {
  if (s <= 0.5) return b - (1.0 - 2.0 * s) * b * (1.0 - b);
  float d = b <= 0.25 ? ((16.0 * b - 12.0) * b + 4.0) * b : sqrt(b);
  return b + (2.0 * s - 1.0) * (d - b);
}
float vivid(float b, float s) { return s <= 0.5 ? burn(b, 2.0 * s) : dodge(b, 2.0 * s - 1.0); }
float pin(float b, float s) { return s <= 0.5 ? min(b, 2.0 * s) : max(b, 2.0 * s - 1.0); }
float divide(float b, float s) { return s <= 0.0 ? 1.0 : min(1.0, b / s); }
float lum(vec3 c) { return dot(c, vec3(0.3, 0.59, 0.11)); }
float lo(vec3 c) { return min(c.r, min(c.g, c.b)); }
float hi(vec3 c) { return max(c.r, max(c.g, c.b)); }
float sat(vec3 c) { return hi(c) - lo(c); }
vec3 setLum(vec3 c, float l) {
  c += l - lum(c);
  float n = lo(c), x = hi(c);
  if (n < 0.0) c = l + (c - l) * l / (l - n);
  if (x > 1.0) c = l + (c - l) * (1.0 - l) / (x - l);
  return c;
}
vec3 setSat(vec3 c, float s) { float n = lo(c), r = hi(c) - n; return r <= 0.0 ? vec3(0.0) : (c - n) * s / r; }
vec3 blend(vec3 b, vec3 s) {
  switch (uMode) {
${BLEND_MODES.map((m, i) => `    case ${i}: return ${expand(FORMULAS[m])};`).join("\n")}
  }
  return s;
}
void main() {
  vec4 below = texelFetch(uBelow, ivec2(gl_FragCoord.xy), 0); // colour is multiplied by alpha
  vec2 doc = docAt(gl_FragCoord.xy);
  vec3 warped = uToLayer * vec3(doc, 1.0);
  vec2 uv = uWarped ? warped.xy / warped.z : (doc - uRect.xy) / uRect.zw;
  // Read the textures before any early exit: they need neighbouring pixels to
  // work out how blurred a zoomed-out view should be.
  vec4 src = texture(uLayer, uv);
  float mask = texture(uMask, uv).r;
  result = below;
  if (any(lessThan(uv, vec2(0.0))) || any(greaterThanEqual(uv, vec2(1.0)))) return;
  if (uWarped && warped.z <= 0.0) return;
  if (any(lessThan(doc, vec2(0.0))) || any(greaterThanEqual(doc, uDocSize))) return;
  if (src.a <= 0.0) return;
  float a = src.a * uOpacity * (uHasMask ? mask : 1.0);
  vec3 s = min(src.rgb / src.a, 1.0);
  if (uMode != 0 && below.a > 0.0) s = mix(s, blend(min(below.rgb / below.a, 1.0), s), below.a);
  result = vec4(s * a, a) + below * (1.0 - a);
}`;

/** Puts the finished image on screen with the checkerboard and selection outline. */
export const PRESENT_FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D uImage, uSelection;
uniform bool uHasSelection;
uniform vec2 uDocSize;
uniform float uTime;
out vec4 result;
${VIEW}
bool selected(vec2 frag) {
  vec2 uv = docAt(frag) / uDocSize;
  if (any(lessThan(uv, vec2(0.0))) || any(greaterThanEqual(uv, vec2(1.0)))) return false;
  return texture(uSelection, uv).r >= 0.5;
}
void main() {
  vec2 f = gl_FragCoord.xy, doc = docAt(f);
  vec3 c = vec3(0.118);
  if (all(greaterThanEqual(doc, vec2(0.0))) && all(lessThan(doc, uDocSize))) {
    vec2 cell = floor((vec2(f.x, uScreen.y - f.y) - uPan) / 8.0);
    vec3 checker = mix(vec3(1.0), vec3(0.8), mod(cell.x + cell.y, 2.0));
    vec4 image = texelFetch(uImage, ivec2(f), 0);
    c = image.rgb + checker * (1.0 - image.a);
  }
  if (uHasSelection) {
    bool here = selected(f);
    if (here != selected(f + vec2(1.0, 0.0)) || here != selected(f + vec2(0.0, 1.0)))
      c = vec3(step(4.0, mod(f.x - f.y + uTime * 12.0, 8.0))); // moving dashes
  }
  result = vec4(c, 1.0);
}`;
