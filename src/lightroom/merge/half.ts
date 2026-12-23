const float = new Float32Array(1)
const bits = new Uint32Array(float.buffer)

/** A decimal number in 16 bits: less exact than usual, but it can go far above white. */
export function toHalf(value: number): number {
  if (!(value > 6e-8)) return 0
  float[0] = Math.min(65504, value)
  const n = bits[0]!
  const exponent = (n >>> 23) - 112
  if (exponent <= 0) return Math.round(value * 2 ** 24)
  return ((exponent << 10) | ((n >>> 13) & 1023)) + ((n >>> 12) & 1)
}
export { fromHalf } from '../image/tiff'
