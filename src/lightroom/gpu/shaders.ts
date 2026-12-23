import { MAX_POINTS } from './paths'

export const MAX_MASKS = 12

const HEADER = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 color;
`
const COMMON = `
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
float luma(vec3 c) { return dot(c, LUMA); }
vec3 encode(vec3 c) { // linear light to sRGB
  c = max(c, 0.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
float encode1(float v) { return encode(vec3(v)).r; }
`

const PATH = `
uniform vec2 uPath[${MAX_POINTS}];
uniform int uPathCount;
uniform float uRadius;
uniform vec2 uShape;
float distanceToPath(vec2 p) {
  float best = 1e9;
  for (int i = 0; i < uPathCount; i++) {
    vec2 a = (p - uPath[i]) * uShape;
    vec2 b = (uPath[min(i + 1, uPathCount - 1)] - uPath[i]) * uShape;
    float t = clamp(dot(a, b) / max(1e-12, dot(b, b)), 0.0, 1.0);
    best = min(best, length(a - b * t));
  }
  return best;
}
`

/** Draws one brush stroke as white on black, fading at the edge. */
export const STROKE_SHADER = `${HEADER}${PATH}
uniform float uSoftness;
void main() {
  color = vec4(1.0 - smoothstep(uRadius * (1.0 - max(uSoftness, 0.03)), uRadius, distanceToPath(uv)), 0.0, 0.0, 1.0);
}`

/** Copies a texture as it is. */
export const COPY_SHADER = `${HEADER}
uniform sampler2D uImage;
void main() { color = vec4(texture(uImage, uv).rrr, 1.0); }`

/**
 * Covers a blemish with a clean area from nearby. A plain copy would show as a
 * patch, because the light is never quite the same in both places. So measure
 * the difference all around the edge, spread it smoothly across the inside, and
 * add it to the copy. The seam disappears because it matches exactly there.
 */
export const HEAL_SHADER = `${HEADER}${PATH}
uniform sampler2D uPhoto;
uniform vec4 uArea;        // the part of the photo being redrawn: left, top, width, height
uniform vec2 uOffset;      // from the blemish to the clean area
uniform vec2 uEdge[${MAX_POINTS}];
uniform int uEdgeCount;
uniform float uEdgeLod;
void main() {
  vec2 p = uArea.xy + uv * uArea.zw;
  vec3 original = textureLod(uPhoto, p, 0.0).rgb;
  float cover = 1.0 - smoothstep(uRadius * 0.9, uRadius, distanceToPath(p));
  vec3 difference = vec3(0.0);
  float total = 0.0;
  for (int i = 0; i < uEdgeCount; i++) {
    vec3 gap = textureLod(uPhoto, uEdge[i], uEdgeLod).rgb - textureLod(uPhoto, uEdge[i] + uOffset, uEdgeLod).rgb;
    float d = length((p - uEdge[i]) * uShape) / uRadius;
    float w = 1.0 / (d * d * d + 1e-4);
    difference += gap * w;
    total += w;
  }
  vec3 healed = max(vec3(0.0), textureLod(uPhoto, p + uOffset, 0.0).rgb + difference / max(total, 1e-6));
  color = vec4(mix(original, healed, cover), 1.0);
}`

/** Finds where in the original file an output pixel came from. Matches toSource() in geometry.ts. */
const WARP = `
uniform vec4 uView;       // canvas position to finished-photo position: scale xy, offset xy
uniform vec3 uToSourceX;  // finished-photo position to source position
uniform vec3 uToSourceY;
uniform vec2 uTilt;
uniform float uBend, uFill;
uniform vec2 uShape;
uniform bool uUseOptics;
uniform float uLensBend[5];
uniform vec3 uLensRed, uLensBlue, uLensLight;
vec2 toSource(vec2 out01) {
  vec2 q = (vec2(dot(uToSourceX, vec3(out01, 1.0)), dot(uToSourceY, vec3(out01, 1.0))) - 0.5) * uFill;
  q /= 1.0 + dot(uTilt, q);
  vec2 r = q * uShape;
  float scale = 1.0 + uBend * dot(r, r);
  if (uUseOptics) {
    float d = length(r) * scale;
    scale *= uLensBend[0] + d * (uLensBend[1] + d * (uLensBend[2] + d * (uLensBend[3] + d * uLensBend[4])));
  }
  return q * scale + 0.5;
}
// How much light the lens lost here, to be given back.
float lensLight(vec2 p) {
  if (!uUseOptics) return 1.0;
  vec2 r = (p - 0.5) * uShape;
  float d = dot(r, r);
  return 1.0 / max(0.15, 1.0 + d * (uLensLight.x + d * (uLensLight.y + d * uLensLight.z)));
}
bool outside(vec2 p) { return any(lessThan(p, vec2(0.0))) || any(greaterThan(p, vec2(1.0))); }
`

/**
 * First pass: fetch each pixel from the photo and clean up its noise.
 *
 * Noise is random, so averaging similar pixels cancels it out. The trick is
 * "similar": a neighbor counts only if it looks like the same surface, which
 * keeps edges sharp. Comparing slightly blurred versions of the two pixels
 * stops the noise itself from spoiling that judgement.
 *
 * Values are square-rooted first. Light noise grows with the square root of
 * brightness, so this makes it equally strong in shadows and highlights.
 */
export const RESOLVE_SHADER = `${HEADER}${WARP}
uniform sampler2D uPhoto;
uniform vec2 uTexel;
uniform float uPixelScale;
uniform float uGain;
uniform float uLumaNoise, uColorNoise;  // how different still counts as "similar"
uniform float uLumaMix, uColorMix;

// A lens bends each color slightly differently, which leaves fringes near the
// corners. Fetching red and blue from where they really landed lines them up.
vec3 fetch(vec2 p, float lod) {
  vec3 c = textureLod(uPhoto, p, lod).rgb;
  if (uUseOptics) {
    vec2 q = p - 0.5;
    float d = length(q * uShape);
    c.r = textureLod(uPhoto, 0.5 + q * (uLensRed.x + d * (uLensRed.y + d * uLensRed.z)), lod).r;
    c.b = textureLod(uPhoto, 0.5 + q * (uLensBlue.x + d * (uLensBlue.y + d * uLensBlue.z)), lod).b;
  }
  return c;
}

const vec3 Y = vec3(0.25, 0.5, 0.25);
vec3 split(vec3 c) { // into brightness and two color differences
  c = sqrt(max(c, 0.0) * uGain);
  float y = dot(c, Y);
  return vec3(y, c.r - y, c.b - y);
}
vec3 join(vec3 s) {
  float r = s.x + s.y, b = s.x + s.z;
  vec3 c = max(vec3(r, (s.x - 0.25 * (r + b)) * 2.0, b), 0.0);
  return c * c / uGain;
}

void main() {
  vec2 out01 = vec2(uv.x, 1.0 - uv.y) * uView.xy + uView.zw;
  vec2 p = toSource(out01);
  // Past the edge, repeat the edge, so sharpening sees no false border there.
  p = clamp(p, 0.0, 1.0);
  if (uLumaMix <= 0.0 && uColorMix <= 0.0) { color = vec4((uUseOptics ? fetch(p, log2(max(1.0, 1.0 / uPixelScale))) : texture(uPhoto, p).rgb) * lensLight(p), 1.0); return; }

  // Zoomed out, each screen pixel already averages several photo pixels.
  float shrink = max(1.0, 1.0 / uPixelScale);
  float lod = log2(shrink);
  vec2 unit = uTexel * shrink;
  vec3 here = split(fetch(p, lod));

  // Stuck sensor pixels are far outside the range of the ring around them, so
  // pull each value back into that range. Real detail is wider and stays.
  vec3 low = vec3(9.0), high = vec3(-9.0);
  for (int i = 0; i < 8; i++) {
    float angle = float(i) * 0.7853982;
    vec3 ring = split(fetch(p + vec2(cos(angle), sin(angle)) * unit * 2.5, lod));
    low = min(low, ring);
    high = max(high, ring);
  }
  vec3 calm = clamp(here, low, high);
  here = vec3(mix(here.x, calm.x, uLumaMix), mix(here.yz, calm.yz, uColorMix));
  vec3 result = here;

  if (uLumaMix > 0.0) {
    float guide = split(fetch(p, lod + 1.0)).x;
    float h = uLumaNoise / shrink;
    float sum = 0.0, total = 0.0;
    for (int j = -4; j <= 4; j++) for (int i = -4; i <= 4; i++) {
      vec2 at = p + vec2(i, j) * unit;
      float near = split(fetch(at, lod)).x;
      float nearGuide = split(fetch(at, lod + 1.0)).x;
      float d = (nearGuide - guide) / h;
      float w = exp(-0.5 * d * d - float(i * i + j * j) / 14.0);
      sum += near * w;
      total += w;
    }
    result.x = mix(here.x, sum / total, uLumaMix);
  }

  if (uColorMix > 0.0) {
    // Color blotches are wide, so look further with coarser samples.
    vec3 guide = split(fetch(p, lod + 2.0));
    float h = uColorNoise / shrink;
    vec2 sum = vec2(0.0);
    float total = 0.0;
    for (int j = -3; j <= 3; j++) for (int i = -3; i <= 3; i++) {
      vec3 near = split(fetch(p + vec2(i, j) * unit * 3.0, lod + 1.6));
      vec3 d = (near - vec3(guide.x, clamp(guide.yz, low.yz, high.yz))) / vec3(h * 2.5, h, h);
      float w = exp(-0.5 * dot(d, d) - float(i * i + j * j) / 8.0);
      sum += near.yz * w;
      total += w;
    }
    result.yz = mix(here.yz, sum / total, uColorMix);
  }
  color = vec4(join(result) * lensLight(p), 1.0);
}`

/** Shrinks the photo to a small copy holding its brightness and its haze (the darkest channel). */
export const LUMA_SHADER = `${HEADER}${COMMON}
uniform sampler2D uPhoto;
uniform float uBaseGain;
void main() {
  vec3 c = texture(uPhoto, uv).rgb * uBaseGain;
  color = vec4(encode1(min(1.0, luma(c))), encode1(min(1.0, min(c.r, min(c.g, c.b)))), 0.0, 1.0);
}`

/** Blurs along one direction. Run across, then down, to blur a whole image cheaply. */
export const BLUR_SHADER = `${HEADER}
uniform sampler2D uImage;
uniform vec2 uStep;
void main() {
  vec2 sum = vec2(0.0);
  float total = 0.0;
  for (int i = -16; i <= 16; i++) {
    float w = exp(-float(i * i) / 98.0);
    sum += texture(uImage, uv + uStep * float(i)).rg * w;
    total += w;
  }
  color = vec4(sum / total, 0.0, 1.0);
}`

/**
 * Second pass: the whole develop recipe, run once per output pixel. The order matters:
 * light first (in linear units, where doubling a number doubles the light),
 * then tone and color (in sRGB units, which match how we see).
 */
export const DEVELOP_SHADER = `${HEADER}${COMMON}${WARP}
uniform sampler2D uPhoto;
uniform sampler2D uResolved;  // the first pass, with a border of uPad pixels
uniform sampler2D uBlur;
uniform sampler2D uCurves;
uniform vec2 uSize;          // canvas size in pixels
uniform float uPad;
uniform vec2 uTexel;         // size of one source pixel
uniform float uPixelScale;   // output pixels per source pixel
uniform vec3 uBackground;
uniform mat3 uWhiteBalance;
uniform float uBaseContrast;  // RAW files start flat, so they get a gentle default curve
uniform float uGain, uBaseGain, uBrightest;
uniform float uHighlights, uShadows, uWhites, uBlacks, uContrast;
uniform float uClarity, uSharpen, uVibrance, uSaturation, uVignette;
uniform vec3 uMixer[8];      // hue, saturation, luminance for each color band
uniform vec3 uTint[4];       // shadows, midtones, highlights, everywhere
uniform float uLift[4];
uniform float uBlending, uBalance;
uniform float uTexture, uDehaze, uGrain, uGrainSize;
uniform bool uUseMixer, uUseGrading, uShowClipping;
uniform int uMaskCount, uShowMask;
uniform vec4 uMaskShape[${MAX_MASKS}];  // positions, in fractions of the source
uniform mediump sampler2DArray uBrushes;
uniform vec4 uMaskKind[${MAX_MASKS}];   // 0 linear 1 radial 2 brush, softness, inverted?, brush layer
uniform vec4 uMaskTone[${MAX_MASKS}];   // exposure, contrast, highlights, shadows
uniform vec2 uMaskExtra[${MAX_MASKS}];  // saturation, clarity
uniform vec3 uMaskWarmth[${MAX_MASKS}]; // white balance, in stops per channel

const float BAND_HUES[9] = float[9](0.0, 30.0, 60.0, 120.0, 180.0, 230.0, 275.0, 315.0, 360.0);

vec3 rgbToHsl(vec3 c) {
  float hi = max(c.r, max(c.g, c.b)), lo = min(c.r, min(c.g, c.b)), d = hi - lo;
  float l = (hi + lo) * 0.5;
  if (d < 1e-5) return vec3(0.0, 0.0, l);
  float h = hi == c.r ? mod((c.g - c.b) / d, 6.0) : hi == c.g ? (c.b - c.r) / d + 2.0 : (c.r - c.g) / d + 4.0;
  return vec3(h * 60.0, d / max(1e-5, 1.0 - abs(2.0 * l - 1.0)), l);
}
vec3 hslToRgb(vec3 c) {
  vec3 k = mod(vec3(0.0, 8.0, 4.0) + c.x / 30.0, 12.0);
  return c.z - c.y * min(c.z, 1.0 - c.z) * clamp(min(k - 3.0, 9.0 - k), -1.0, 1.0);
}

// Pulls values above the knee smoothly down so that the brightest possible
// value lands exactly on white. Does nothing when nothing exceeds white.
vec3 shoulder(vec3 c, float peak) {
  const float knee = 0.7;
  float m = (peak - knee) / (1.0 - knee);
  vec3 t = max(c - knee, 0.0) / (1.0 - knee);
  return min(c, knee) + (1.0 - knee) * t * (1.0 + t / (m * m)) / (1.0 + t);
}

float seenLuma(vec3 c) { return encode1(min(1.0, luma(c) * uBaseGain)); }
vec4 resolved(vec2 offset) { return texture(uResolved, (uv * uSize + uPad + offset) / (uSize + 2.0 * uPad)); }

// Brightness around p, softened by about 2^lod source pixels.
float softLuma(vec2 p, float lod) {
  vec2 d = uTexel * exp2(lod) * 0.5;
  return 0.25 * (seenLuma(textureLod(uPhoto, p + d, lod).rgb) + seenLuma(textureLod(uPhoto, p - d, lod).rgb) +
                 seenLuma(textureLod(uPhoto, p + vec2(d.x, -d.y), lod).rgb) + seenLuma(textureLod(uPhoto, p + vec2(-d.x, d.y), lod).rgb));
}

// How strongly a mask applies here, from 0 to 1.
float maskAt(int i, vec2 p) {
  vec4 s = uMaskShape[i];
  float w;
  if (uMaskKind[i].x > 1.5) {
    w = texture(uBrushes, vec3(p, uMaskKind[i].w)).r;
  } else if (uMaskKind[i].x < 0.5) {
    vec2 along = (s.zw - s.xy) * uShape;
    w = 1.0 - smoothstep(0.0, 1.0, dot((p - s.xy) * uShape, along) / max(1e-6, dot(along, along)));
  } else {
    float r = length((p - s.xy) / max(s.zw, 1e-4));
    w = 1.0 - smoothstep(1.0 - uMaskKind[i].y - 0.005, 1.005, r);
  }
  return uMaskKind[i].z > 0.5 ? 1.0 - w : w;
}

float random(vec2 cell) {
  uvec2 n = uvec2(ivec2(cell) + 32768);
  uint h = n.x * 1597334677u ^ n.y * 3812015801u;
  h = (h ^ (h >> 15)) * 2246822519u;
  return float((h ^ (h >> 13)) & 0xffffffu) / 16777215.0;
}
float speckle(vec2 at) { // random values, blended smoothly between grid points
  vec2 cell = floor(at), f = smoothstep(0.0, 1.0, at - cell);
  return mix(mix(random(cell), random(cell + vec2(1, 0)), f.x), mix(random(cell + vec2(0, 1)), random(cell + 1.0), f.x), f.y) - 0.5;
}

void main() {
  vec2 out01 = vec2(uv.x, 1.0 - uv.y) * uView.xy + uView.zw;
  vec2 p = toSource(out01);
  if (outside(out01) || outside(p)) {
    color = vec4(uBackground, 1.0);
    return;
  }
  vec3 source = resolved(vec2(0.0)).rgb;

  // Masks add to the main sliders, by however much each one covers this pixel.
  vec4 tone = vec4(0.0, uContrast, uHighlights, uShadows);
  vec2 extra = vec2(0.0, uClarity);
  vec3 warmth = vec3(0.0);
  float shown = 0.0;
  for (int i = 0; i < uMaskCount; i++) {
    float w = maskAt(i, p);
    tone += uMaskTone[i] * w;
    extra += uMaskExtra[i] * w;
    warmth += uMaskWarmth[i] * w;
    if (i == uShowMask) shown = w;
  }
  tone.yzw = clamp(tone.yzw, -1.0, 1.0);

  // 1. White balance and exposure.
  vec3 c = max(uWhiteBalance * source, 0.0) * uGain * exp2(tone.x + warmth);

  // 2. Highlights and shadows, measured in stops from middle gray.
  float stops = log2(max(luma(c), 1e-6) / 0.18);
  c *= exp2(tone.z * 1.4 * smoothstep(-0.3, 2.6, stops) + tone.w * 1.8 * smoothstep(0.3, -4.0, stops) * smoothstep(-13.0, -7.0, stops));

  // 3. Fit into the displayable range, then switch to sRGB units.
  c = encode(shoulder(c, max(1.0, uGain * uBrightest * exp2(tone.x + tone.z * 1.4))));

  // Haze lifts every channel by the same veil of light. The darkest channel
  // nearby shows how thick it is, so subtract that much and stretch back out.
  vec2 nearby = texture(uBlur, p).rg;
  if (uDehaze > 0.0) {
    float clear = 1.0 - uDehaze * 0.8 * nearby.g;
    c = max(vec3(0.0), (c - (1.0 - clear)) / clear);
  } else c = mix(c, vec3(0.82), -uDehaze * 0.6);

  // 4. White and black points, then contrast around the middle.
  float black = -uBlacks * 0.12, white = 1.0 - uWhites * 0.18;
  c = clamp((c - black) / (white - black), 0.0, 1.0);
  c = mix(c, c * c * (3.0 - 2.0 * c), uBaseContrast);
  vec3 s = c * c * (3.0 - 2.0 * c);
  c = tone.y >= 0.0 ? mix(c, s, tone.y * 0.8) : mix(c, 0.5 + (c - 0.5) * 0.5, -tone.y);

  // 5. Clarity (contrast between broad areas), texture (between small patches)
  //    and sharpening (between neighbors).
  // The blurred copy was made before the lens correction, so compare like with like.
  float light = lensLight(p);
  float here = seenLuma(source / light);
  float mid = 1.0 - pow(abs(2.0 * luma(c) - 1.0), 3.0);
  c += (here - nearby.r) * clamp(extra.y, -1.0, 1.0) * 0.7 * mid;
  if (uTexture != 0.0) c += (softLuma(p, 1.5) - softLuma(p, 4.0)) * uTexture * 1.2 * mid;
  if (uSharpen > 0.0) {
    float far = clamp(uPixelScale, 1.0, uPad); // one photo pixel, on screen
    float around = 0.25 * (seenLuma(resolved(vec2(far, 0.0)).rgb) + seenLuma(resolved(vec2(-far, 0.0)).rgb) +
                           seenLuma(resolved(vec2(0.0, far)).rgb) + seenLuma(resolved(vec2(0.0, -far)).rgb));
    c += (here - around) * uSharpen * 2.5 * min(1.0, uPixelScale);
  }
  c = clamp(c, 0.0, 1.0);

  // 6. Tone curves, looked up from a table. The half-texel inset keeps 0 and 1 exact.
  vec3 at = (c * 1023.0 + 0.5) / 1024.0;
  c = vec3(texture(uCurves, vec2(at.r, 0.5)).r, texture(uCurves, vec2(at.g, 0.5)).g, texture(uCurves, vec2(at.b, 0.5)).b);

  // 7. Color mixer: blend the two bands nearest this hue.
  if (uUseMixer) {
    vec3 hsl = rgbToHsl(c);
    vec3 shift = vec3(0.0);
    for (int i = 0; i < 8; i++) {
      if (hsl.x >= BAND_HUES[i] && hsl.x <= BAND_HUES[i + 1]) {
        float t = smoothstep(BAND_HUES[i], BAND_HUES[i + 1], hsl.x);
        shift = mix(uMixer[i], uMixer[(i + 1) % 8], t);
        break;
      }
    }
    float chroma = max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b));
    float strength = smoothstep(0.0, 0.12, chroma); // grays have no hue to adjust
    c = hslToRgb(vec3(hsl.x + shift.x * 30.0 + 360.0, hsl.yz));
    float y = luma(c);
    c = y + (c - y) * (1.0 + shift.y * strength);
    c *= exp2(shift.z * strength * 1.0);
    c = clamp(c, 0.0, 1.0);
  }

  // 8. Vibrance favours muted colors; saturation treats all the same.
  float y = luma(c);
  float vivid = max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b));
  c = y + (c - y) * max(0.0, 1.0 + uSaturation + extra.x) * (1.0 + uVibrance * (1.0 - smoothstep(0.0, 0.8, vivid)));
  c = clamp(c, 0.0, 1.0);

  // 9. Color grading: a tint for each tonal range.
  if (uUseGrading) {
    y = luma(c);
    float center = 0.5 - uBalance * 0.25;
    float soft = mix(0.08, 0.5, uBlending);
    float high = smoothstep(center - soft * 0.5, center + soft + 0.1, y);
    float low = 1.0 - smoothstep(center - soft - 0.1, center + soft * 0.5, y);
    float middle = max(0.0, 1.0 - high - low) + min(high, low);
    // Fade out at pure black and white so they stay clean.
    float keep = smoothstep(0.0, 0.06, y) * (1.0 - smoothstep(0.96, 1.0, y) * 0.6);
    c += keep * (uTint[0] * low + uTint[1] * middle + uTint[2] * high + uTint[3]);
    c *= exp2(uLift[0] * low + uLift[1] * middle + uLift[2] * high + uLift[3]);
  }

  // 10. Vignette, measured on the cropped photo.
  float edge = smoothstep(0.35, 1.05, length((out01 - 0.5) * 1.414));
  c = uVignette < 0.0 ? c * (1.0 + uVignette * edge * 0.9) : mix(c, vec3(1.0), uVignette * edge * 0.7);

  // 11. Film grain, strongest in the midtones. Sized in photo pixels, and faded
  //     when zoomed out, so the screen matches the exported file.
  if (uGrain > 0.0) {
    float size = mix(1.0, 5.0, uGrainSize);
    vec2 at = p / uTexel / size;
    float n = speckle(at) + 0.5 * speckle(at * 2.3 + 17.0);
    c += n * uGrain * 0.45 * (1.0 - pow(abs(2.0 * luma(c) - 1.0), 2.0) * 0.8) * min(1.0, uPixelScale * size * 0.7);
  }
  c = clamp(c, 0.0, 1.0);

  if (uShowClipping) {
    if (max(c.r, max(c.g, c.b)) > 0.998) c = vec3(1.0, 0.1, 0.1);
    else if (max(c.r, max(c.g, c.b)) < 0.002) c = vec3(0.15, 0.35, 1.0);
  }
  if (uShowMask >= 0) c = mix(c, vec3(0.9, 0.15, 0.15), shown * 0.55);
  color = vec4(c, 1.0);
}`
