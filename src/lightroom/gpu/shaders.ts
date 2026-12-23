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

/** Shrinks the photo to a small grayscale copy, the start of the clarity blur. */
export const LUMA_SHADER = `${HEADER}${COMMON}
uniform sampler2D uPhoto;
uniform float uBaseGain;
void main() { color = vec4(encode1(min(1.0, luma(texture(uPhoto, uv).rgb) * uBaseGain)), 0.0, 0.0, 1.0); }`

/** Blurs along one direction. Run across, then down, to blur a whole image cheaply. */
export const BLUR_SHADER = `${HEADER}
uniform sampler2D uImage;
uniform vec2 uStep;
void main() {
  float sum = 0.0, total = 0.0;
  for (int i = -16; i <= 16; i++) {
    float w = exp(-float(i * i) / 98.0);
    sum += texture(uImage, uv + uStep * float(i)).r * w;
    total += w;
  }
  color = vec4(sum / total, 0.0, 0.0, 1.0);
}`

/**
 * The whole develop recipe, run once per output pixel. The order matters:
 * light first (in linear units, where doubling a number doubles the light),
 * then tone and color (in sRGB units, which match how we see).
 */
export const DEVELOP_SHADER = `${HEADER}${COMMON}
uniform sampler2D uPhoto;
uniform sampler2D uBlur;
uniform sampler2D uCurves;
uniform vec4 uView;          // canvas position to finished-photo position: scale xy, offset xy
uniform vec3 uToSourceX;     // finished-photo position to source position
uniform vec3 uToSourceY;
uniform vec2 uTexel;         // size of one source pixel
uniform float uPixelScale;   // output pixels per source pixel
uniform vec3 uBackground;
uniform mat3 uWhiteBalance;
uniform float uBaseContrast;  // RAW files start flat, so they get a gentle default curve
uniform float uGain, uWhitePoint, uBaseGain;
uniform float uHighlights, uShadows, uWhites, uBlacks, uContrast;
uniform float uClarity, uSharpen, uVibrance, uSaturation, uVignette;
uniform vec3 uMixer[8];      // hue, saturation, luminance for each color band
uniform vec3 uTint[4];       // shadows, midtones, highlights, everywhere
uniform float uLift[4];
uniform float uBlending, uBalance;
uniform bool uUseMixer, uUseGrading;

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

float sourceLuma(vec2 p) { return encode1(min(1.0, luma(textureLod(uPhoto, p, 0.0).rgb) * uBaseGain)); }

void main() {
  vec2 out01 = vec2(uv.x, 1.0 - uv.y) * uView.xy + uView.zw;
  if (any(lessThan(out01, vec2(0.0))) || any(greaterThan(out01, vec2(1.0)))) {
    color = vec4(uBackground, 1.0);
    return;
  }
  vec2 p = vec2(dot(uToSourceX, vec3(out01, 1.0)), dot(uToSourceY, vec3(out01, 1.0)));
  vec3 source = texture(uPhoto, p).rgb;

  // 1. White balance and exposure.
  vec3 c = max(uWhiteBalance * source, 0.0) * uGain;

  // 2. Highlights and shadows, measured in stops from middle gray.
  float stops = log2(max(luma(c), 1e-6) / 0.18);
  c *= exp2(uHighlights * 1.4 * smoothstep(-0.3, 2.6, stops) + uShadows * 1.8 * smoothstep(0.3, -4.0, stops) * smoothstep(-13.0, -7.0, stops));

  // 3. Fit into the displayable range, then switch to sRGB units.
  c = encode(shoulder(c, uWhitePoint));

  // 4. White and black points, then contrast around the middle.
  float black = -uBlacks * 0.12, white = 1.0 - uWhites * 0.18;
  c = clamp((c - black) / (white - black), 0.0, 1.0);
  c = mix(c, c * c * (3.0 - 2.0 * c), uBaseContrast);
  vec3 s = c * c * (3.0 - 2.0 * c);
  c = uContrast >= 0.0 ? mix(c, s, uContrast * 0.8) : mix(c, 0.5 + (c - 0.5) * 0.5, -uContrast);

  // 5. Clarity (contrast between broad areas) and sharpening (between neighbors).
  float here = encode1(min(1.0, luma(source) * uBaseGain));
  float mid = 1.0 - pow(abs(2.0 * luma(c) - 1.0), 3.0);
  c += (here - texture(uBlur, p).r) * uClarity * 0.7 * mid;
  if (uSharpen > 0.0) {
    float center = sourceLuma(p);
    float around = 0.25 * (sourceLuma(p + vec2(uTexel.x, 0.0)) + sourceLuma(p - vec2(uTexel.x, 0.0)) +
                           sourceLuma(p + vec2(0.0, uTexel.y)) + sourceLuma(p - vec2(0.0, uTexel.y)));
    c += (center - around) * uSharpen * 2.5 * min(1.0, uPixelScale);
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
  c = y + (c - y) * max(0.0, 1.0 + uSaturation) * (1.0 + uVibrance * (1.0 - smoothstep(0.0, 0.8, vivid)));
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

  color = vec4(clamp(c, 0.0, 1.0), 1.0);
}`
