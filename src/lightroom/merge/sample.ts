/** Reads between pixels, using the 16 around the spot. Sharper than averaging the nearest four. */
export function sampleCubic(pixels: Uint16Array, width: number, height: number, x: number, y: number, out: Float32Array): void {
  const x1 = Math.floor(x)
  const y1 = Math.floor(y)
  const fx = x - x1
  const fy = y - y1
  const a0 = fx * (-0.5 + fx * (1 - 0.5 * fx))
  const a1 = 1 + fx * fx * (1.5 * fx - 2.5)
  const a2 = fx * (0.5 + fx * (2 - 1.5 * fx))
  const a3 = fx * fx * (0.5 * fx - 0.5)
  const x0 = (x1 > 0 ? x1 - 1 : 0) * 3
  const x2 = (x1 < width - 1 ? x1 + 1 : width - 1) * 3
  const x3 = (x1 < width - 2 ? x1 + 2 : width - 1) * 3
  const xx = x1 * 3
  let r = 0
  let g = 0
  let b = 0
  for (let j = 0; j < 4; j++) {
    const w = j === 0 ? fy * (-0.5 + fy * (1 - 0.5 * fy)) : j === 1 ? 1 + fy * fy * (1.5 * fy - 2.5) : j === 2 ? fy * (0.5 + fy * (2 - 1.5 * fy)) : fy * fy * (0.5 * fy - 0.5)
    const row = Math.min(height - 1, Math.max(0, y1 + j - 1)) * width * 3
    const i0 = row + x0
    const i1 = row + xx
    const i2 = row + x2
    const i3 = row + x3
    r += w * (a0 * pixels[i0]! + a1 * pixels[i1]! + a2 * pixels[i2]! + a3 * pixels[i3]!)
    g += w * (a0 * pixels[i0 + 1]! + a1 * pixels[i1 + 1]! + a2 * pixels[i2 + 1]! + a3 * pixels[i3 + 1]!)
    b += w * (a0 * pixels[i0 + 2]! + a1 * pixels[i1 + 2]! + a2 * pixels[i2 + 2]! + a3 * pixels[i3 + 2]!)
  }
  out[0] = r < 0 ? 0 : r > 65535 ? 65535 : r
  out[1] = g < 0 ? 0 : g > 65535 ? 65535 : g
  out[2] = b < 0 ? 0 : b > 65535 ? 65535 : b
}
