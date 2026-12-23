// Blend modes: how a layer's colour (s, source) mixes with what is below it
// (b, backdrop). Values run 0..1. gpu/shaders.ts has the same formulas for the
// graphics card, and the GPU check page compares the two.

export const BLEND_MODES = [
  "normal", "darken", "multiply", "color-burn", "linear-burn",
  "lighten", "screen", "color-dodge", "linear-dodge",
  "overlay", "soft-light", "hard-light", "vivid-light", "linear-light", "pin-light", "hard-mix",
  "difference", "exclusion", "subtract", "divide",
  "hue", "saturation", "color", "luminosity",
] as const;
export type BlendMode = (typeof BLEND_MODES)[number];

type Rgb = [number, number, number];

const burn = (b: number, s: number) => (b >= 1 ? 1 : s <= 0 ? 0 : 1 - Math.min(1, (1 - b) / s));
const dodge = (b: number, s: number) => (b <= 0 ? 0 : s >= 1 ? 1 : Math.min(1, b / (1 - s)));
const hardLight = (b: number, s: number) => (s <= 0.5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s));
const softLight = (b: number, s: number) => {
  if (s <= 0.5) return b - (1 - 2 * s) * b * (1 - b);
  const d = b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b);
  return b + (2 * s - 1) * (d - b);
};
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Modes that treat red, green and blue independently. */
const perChannel: Partial<Record<BlendMode, (b: number, s: number) => number>> = {
  normal: (_b, s) => s,
  darken: Math.min,
  multiply: (b, s) => b * s,
  "color-burn": burn,
  "linear-burn": (b, s) => clamp01(b + s - 1),
  lighten: Math.max,
  screen: (b, s) => b + s - b * s,
  "color-dodge": dodge,
  "linear-dodge": (b, s) => clamp01(b + s),
  overlay: (b, s) => hardLight(s, b),
  "soft-light": softLight,
  "hard-light": hardLight,
  "vivid-light": (b, s) => (s <= 0.5 ? burn(b, 2 * s) : dodge(b, 2 * s - 1)),
  "linear-light": (b, s) => clamp01(b + 2 * s - 1),
  "pin-light": (b, s) => (s <= 0.5 ? Math.min(b, 2 * s) : Math.max(b, 2 * s - 1)),
  "hard-mix": (b, s) => (b + s >= 0.9999 ? 1 : 0),
  difference: (b, s) => Math.abs(b - s),
  exclusion: (b, s) => b + s - 2 * b * s,
  subtract: (b, s) => clamp01(b - s),
  divide: (b, s) => (s <= 0 ? 1 : Math.min(1, b / s)),
};

// The last four modes work on perceived lightness ("lum") and colourfulness
// ("sat") of the whole pixel, using the W3C compositing definitions.
const lum = (c: Rgb) => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
const sat = (c: Rgb) => Math.max(...c) - Math.min(...c);

function setLum(c: Rgb, l: number): Rgb {
  const d = l - lum(c);
  let out: Rgb = [c[0] + d, c[1] + d, c[2] + d];
  const n = Math.min(...out), x = Math.max(...out);
  // Shifting can push a channel outside 0..1. Pull it back towards grey.
  if (n < 0) out = out.map((v) => l + ((v - l) * l) / (l - n)) as Rgb;
  if (x > 1) out = out.map((v) => l + ((v - l) * (1 - l)) / (x - l)) as Rgb;
  return out;
}

function setSat(c: Rgb, s: number): Rgb {
  const n = Math.min(...c), range = Math.max(...c) - n;
  return range <= 0 ? [0, 0, 0] : (c.map((v) => ((v - n) * s) / range) as Rgb);
}

export function blendPixel(mode: BlendMode, b: Rgb, s: Rgb): Rgb {
  const f = perChannel[mode];
  if (f) return [f(b[0], s[0]), f(b[1], s[1]), f(b[2], s[2])];
  switch (mode) {
    case "hue": return setLum(setSat(s, sat(b)), lum(b));
    case "saturation": return setLum(setSat(b, sat(s)), lum(b));
    case "color": return setLum(s, lum(b));
    default: return setLum(b, lum(s)); // luminosity
  }
}
