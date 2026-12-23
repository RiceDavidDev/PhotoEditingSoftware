/**
 * Color profiles say what a file's numbers mean: "all red" is a different red in
 * an iPhone photo (Display P3) than in an ordinary JPEG (sRGB). This reads the
 * common kind, which is three curves and a 3 by 3 matrix.
 */
export interface Profile {
  /** Turns a stored value, 0 to 1, into an amount of light. */
  curves: [Curve, Curve, Curve]
  /** From the file's red, green and blue light to sRGB's. */
  matrix: number[]
}
type Curve = (v: number) => number

export const srgbCurve: Curve = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)

const FROM_XYZ = [3.1338561, -1.6168667, -0.4906146, -0.9787684, 1.9161415, 0.033454, 0.0719453, -0.2289914, 1.4052427]
const multiply = (a: number[], b: number[]): number[] =>
  Array.from({ length: 9 }, (_, i) => [0, 1, 2].reduce((sum, k) => sum + a[Math.floor(i / 3) * 3 + k]! * b[k * 3 + (i % 3)]!, 0))

/** Display P3, for files that name it by number instead of carrying a profile. */
export const DISPLAY_P3: Profile = {
  curves: [srgbCurve, srgbCurve, srgbCurve],
  matrix: multiply(FROM_XYZ, [0.51512, 0.29198, 0.1571, 0.2412, 0.69225, 0.06657, -0.00105, 0.04189, 0.78407])
}

function readCurve(view: DataView, at: number): Curve | null {
  const type = view.getUint32(at)
  if (type === 0x63757276) {
    // "curv": nothing, one gamma, or a table
    const count = view.getUint32(at + 8)
    if (count === 0) return (v) => v
    if (count === 1) {
      const gamma = view.getUint16(at + 12) / 256
      return (v) => v ** gamma
    }
    const table = Float64Array.from({ length: count }, (_, i) => view.getUint16(at + 12 + i * 2) / 65535)
    return (v) => {
      const x = Math.min(1, Math.max(0, v)) * (count - 1)
      const i = Math.min(count - 2, Math.floor(x))
      return table[i]! + (table[i + 1]! - table[i]!) * (x - i)
    }
  }
  if (type !== 0x70617261) return null
  // "para": a formula with up to seven numbers
  const kind = view.getUint16(at + 8)
  const p = Array.from({ length: [1, 3, 4, 5, 7][kind] ?? 0 }, (_, i) => view.getInt32(at + 12 + i * 4) / 65536)
  const [g = 1, a = 1, b = 0, c = 0, d = 0, e = 0, f = 0] = p
  if (kind === 0) return (v) => v ** g
  if (kind === 1) return (v) => (v >= -b / a ? (a * v + b) ** g : 0)
  if (kind === 2) return (v) => (v >= -b / a ? (a * v + b) ** g : 0) + c
  if (kind === 3) return (v) => (v >= d ? (a * v + b) ** g : c * v)
  if (kind === 4) return (v) => (v >= d ? (a * v + b) ** g + e : c * v + f)
  return null
}

/** Returns null for profiles of a kind we can't read, and for plain sRGB, which needs no change. */
export function readProfile(bytes: Uint8Array): Profile | null {
  try {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const tags = new Map<string, number>()
    for (let i = 0; i < view.getUint32(128); i++) {
      const at = 132 + i * 12
      tags.set(String.fromCharCode(...bytes.subarray(at, at + 4)), view.getUint32(at + 4))
    }
    const columns = ['rXYZ', 'gXYZ', 'bXYZ'].map((name) => [8, 12, 16].map((offset) => view.getInt32(tags.get(name)! + offset) / 65536))
    const curves = ['rTRC', 'gTRC', 'bTRC'].map((name) => readCurve(view, tags.get(name)!))
    if (curves.some((curve) => !curve)) return null
    const matrix = multiply(FROM_XYZ, [0, 1, 2].flatMap((row) => columns.map((column) => column[row]!)))
    const plain =
      matrix.every((value, i) => Math.abs(value - (i % 4 === 0 ? 1 : 0)) < 0.004) &&
      curves.every((curve) => [0.05, 0.2, 0.5, 0.8].every((v) => Math.abs(curve!(v) - srgbCurve(v)) < 0.004))
    return plain ? null : { matrix, curves: curves as Profile['curves'] }
  } catch {
    return null // damaged, or a kind without these entries
  }
}
