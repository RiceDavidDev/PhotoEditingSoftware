type Matrix = number[] // 3x3, row by row

const multiply = (a: Matrix, b: Matrix): Matrix =>
  Array.from({ length: 9 }, (_, i) => {
    const row = Math.floor(i / 3) * 3
    const col = i % 3
    return a[row]! * b[col]! + a[row + 1]! * b[col + 3]! + a[row + 2]! * b[col + 6]!
  })
const apply = (m: Matrix, [x, y, z]: number[]): number[] =>
  [0, 3, 6].map((r) => m[r]! * x! + m[r + 1]! * y! + m[r + 2]! * z!)

const RGB_TO_XYZ = [0.4124564, 0.3575761, 0.1804375, 0.2126729, 0.7151522, 0.072175, 0.0193339, 0.119192, 0.9503041]
const XYZ_TO_RGB = [3.2404542, -1.5371385, -0.4985314, -0.969266, 1.8760108, 0.041556, 0.0556434, -0.2040259, 1.0572252]
const BRADFORD = [0.8951, 0.2664, -0.1614, -0.7502, 1.7135, 0.0367, 0.0389, -0.0685, 1.0296]
const BRADFORD_INVERSE = [0.9869929, -0.1470543, 0.1599627, 0.4323053, 0.5183603, 0.0492912, -0.0085287, 0.0400428, 0.9684867]

/** The color of daylight at a given temperature in kelvin (CIE daylight locus). */
function daylight(kelvin: number): [number, number] {
  const t = 1000 / kelvin
  const x =
    kelvin <= 7000
      ? -4.607 * t ** 3 + 2.9678 * t ** 2 + 0.09911 * t + 0.244063
      : -2.0064 * t ** 3 + 1.9018 * t ** 2 + 0.24748 * t + 0.23704
  return [x, -3 * x * x + 2.87 * x - 0.275]
}

/**
 * White balance as a 3x3 matrix. It answers "what would this scene look like if
 * the light had been a different color?" by scaling the responses of the eye's
 * three cone types (the Bradford method), which is why skin tones survive it
 * better than simply scaling red and blue.
 */
export function whiteBalanceMatrix(temp: number, tint: number): Matrix {
  if (temp === 0 && tint === 0) return [1, 0, 0, 0, 1, 0, 0, 0, 1]
  // Steps are even in 1/kelvin, because that is how the eye judges warmth.
  const [x, shiftedY] = daylight(1e6 / (1e6 / 6504 + temp * 0.9))
  const y = shiftedY - tint * 0.0004
  const [x0, y0] = daylight(6504)
  const xyz = (cx: number, cy: number): number[] => [cx / cy, 1, (1 - cx - cy) / cy]
  const from = apply(BRADFORD, xyz(x0, y0))
  const to = apply(BRADFORD, xyz(x, y))
  const scale = [to[0]! / from[0]!, 0, 0, 0, to[1]! / from[1]!, 0, 0, 0, to[2]! / from[2]!]
  return multiply(XYZ_TO_RGB, multiply(BRADFORD_INVERSE, multiply(scale, multiply(BRADFORD, RGB_TO_XYZ))))
}

/** A color wheel position as the push it gives red, green and blue, with no brightness change. */
export function wheelTint(hue: number, sat: number): [number, number, number] {
  const channel = (offset: number): number => {
    const k = (offset + hue / 30) % 12
    return 0.5 - 0.5 * Math.max(-1, Math.min(k - 3, 9 - k, 1))
  }
  const rgb = [channel(0), channel(8), channel(4)] as const
  const luma = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]
  const amount = (sat / 100) * 0.35
  return [(rgb[0] - luma) * amount, (rgb[1] - luma) * amount, (rgb[2] - luma) * amount]
}
