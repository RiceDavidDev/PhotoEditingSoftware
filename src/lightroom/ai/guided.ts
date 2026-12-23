/** Averages every value with its neighbors up to r away. The time it takes doesn't depend on r. */
export function boxBlur(from: Float32Array, width: number, height: number, r: number): Float32Array {
  const across = new Float32Array(from.length)
  for (let y = 0; y < height; y++) {
    const row = y * width
    let sum = 0
    for (let x = 0; x < Math.min(r, width); x++) sum += from[row + x]!
    for (let x = 0; x < width; x++) {
      if (x + r < width) sum += from[row + x + r]!
      if (x - r - 1 >= 0) sum -= from[row + x - r - 1]!
      across[row + x] = sum / (Math.min(width - 1, x + r) - Math.max(0, x - r) + 1)
    }
  }
  const out = new Float32Array(from.length)
  const sums = new Float64Array(width)
  for (let y = 0; y < Math.min(r, height); y++) for (let x = 0; x < width; x++) sums[x]! += across[y * width + x]!
  for (let y = 0; y < height; y++) {
    const count = Math.min(height - 1, y + r) - Math.max(0, y - r) + 1
    for (let x = 0; x < width; x++) {
      if (y + r < height) sums[x]! += across[(y + r) * width + x]!
      if (y - r - 1 >= 0) sums[x]! -= across[(y - r - 1) * width + x]!
      out[y * width + x] = sums[x]! / count
    }
  }
  return out
}

/**
 * Snaps a rough mask to the edges in the photo (a "guided filter").
 *
 * In every small neighborhood it finds the mix of red, green and blue that best
 * predicts the rough mask, then uses that mix to redraw it. Where the photo has a
 * sharp edge, the redrawn mask gets one too.
 */
export function guidedFilter(rgb: [Float32Array, Float32Array, Float32Array], mask: Float32Array, width: number, height: number, r: number, softness: number): Float32Array {
  const n = mask.length
  const blur = (values: Float32Array): Float32Array => boxBlur(values, width, height, r)
  const product = (a: Float32Array, b: Float32Array): Float32Array => a.map((value, i) => value * b[i]!)
  const [R, G, B] = rgb
  const [mr, mg, mb, mm] = [blur(R), blur(G), blur(B), blur(mask)]
  const [rr, rg, rb, gg, gb, bb] = [blur(product(R, R)), blur(product(R, G)), blur(product(R, B)), blur(product(G, G)), blur(product(G, B)), blur(product(B, B))]
  const [rm, gm, bm] = [blur(product(R, mask)), blur(product(G, mask)), blur(product(B, mask))]
  const [ar, ag, ab, base] = [new Float32Array(n), new Float32Array(n), new Float32Array(n), new Float32Array(n)]
  for (let i = 0; i < n; i++) {
    // How the three colors vary together here, and how the mask varies with each.
    const a = rr[i]! - mr[i]! ** 2 + softness
    const b = rg[i]! - mr[i]! * mg[i]!
    const c = rb[i]! - mr[i]! * mb[i]!
    const d = gg[i]! - mg[i]! ** 2 + softness
    const e = gb[i]! - mg[i]! * mb[i]!
    const f = bb[i]! - mb[i]! ** 2 + softness
    const x = rm[i]! - mr[i]! * mm[i]!
    const y = gm[i]! - mg[i]! * mm[i]!
    const z = bm[i]! - mb[i]! * mm[i]!
    const [p, q, s] = [d * f - e * e, c * e - b * f, b * e - c * d]
    const det = a * p + b * q + c * s
    ar[i] = (p * x + q * y + s * z) / det
    ag[i] = (q * x + (a * f - c * c) * y + (b * c - a * e) * z) / det
    ab[i] = (s * x + (b * c - a * e) * y + (a * d - b * b) * z) / det
    base[i] = mm[i]! - ar[i]! * mr[i]! - ag[i]! * mg[i]! - ab[i]! * mb[i]!
  }
  const [br, bg, bblue, bbase] = [blur(ar), blur(ag), blur(ab), blur(base)]
  return mask.map((_, i) => Math.min(1, Math.max(0, br[i]! * R[i]! + bg[i]! * G[i]! + bblue[i]! * B[i]! + bbase[i]!)))
}
