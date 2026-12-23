// Selections. A selection is a greyscale picture the size of the canvas:
// 255 = selected, 0 = not, and in between for smooth or feathered edges.
import { bytes } from "../model/types.ts";
import type { Bytes, Point, Rect } from "../model/types.ts";

export type CombineMode = "replace" | "add" | "subtract" | "intersect";

export function rectSelection(w: number, h: number, r: Rect): Bytes {
  const m = bytes(w * h);
  const x0 = clampInt(r.x, w), x1 = clampInt(r.x + r.w, w);
  const y0 = clampInt(r.y, h), y1 = clampInt(r.y + r.h, h);
  for (let y = y0; y < y1; y++) m.fill(255, y * w + x0, y * w + x1);
  return m;
}
const clampInt = (v: number, max: number) => Math.min(max, Math.max(0, Math.round(v)));

export function ellipseSelection(w: number, h: number, r: Rect): Bytes {
  const rx = r.w / 2, ry = r.h / 2, cx = r.x + rx, cy = r.y + ry;
  return scanFill(w, h, r.y, r.y + r.h, (y) => {
    const t = (y - cy) / ry;
    if (Math.abs(t) >= 1) return [];
    const half = rx * Math.sqrt(1 - t * t);
    return [cx - half, cx + half];
  });
}

export function polygonSelection(w: number, h: number, pts: readonly Point[]): Bytes {
  if (pts.length < 3) return bytes(w * h);
  let top = Infinity, bottom = -Infinity;
  for (const p of pts) { top = Math.min(top, p.y); bottom = Math.max(bottom, p.y); }
  return scanFill(w, h, top, bottom, (y) => {
    // Where a horizontal line crosses the outline. Between the 1st and 2nd
    // crossing is inside, between the 2nd and 3rd is outside, and so on.
    const xs: number[] = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      if (a.y <= y !== b.y <= y) xs.push(a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x));
    }
    return xs.sort((p, q) => p - q);
  });
}

/** Fills a shape line by line. Four thin lines per pixel row give smooth edges. */
function scanFill(w: number, h: number, top: number, bottom: number, spans: (y: number) => number[]): Bytes {
  const SUB = 4;
  const m = bytes(w * h);
  const row = new Float32Array(w);
  const y1 = Math.min(h, Math.ceil(bottom));
  for (let y = Math.max(0, Math.floor(top)); y < y1; y++) {
    row.fill(0);
    for (let s = 0; s < SUB; s++) {
      const xs = spans(y + (s + 0.5) / SUB);
      for (let i = 0; i + 1 < xs.length; i += 2) {
        const a = Math.max(0, xs[i]), b = Math.min(w, xs[i + 1]);
        for (let x = Math.floor(a); x < b; x++) row[x] += Math.min(b, x + 1) - Math.max(a, x);
      }
    }
    for (let x = 0; x < w; x++) if (row[x] > 0) m[y * w + x] = (row[x] / SUB) * 255;
  }
  return m;
}

/** Magic wand: pixels whose colour is within `tolerance` (0-255) of the clicked one. */
export function wandSelection(img: Bytes, w: number, h: number, px: number, py: number, tolerance: number, contiguous: boolean): Bytes {
  const m = bytes(w * h);
  px = Math.floor(px); py = Math.floor(py);
  if (px < 0 || py < 0 || px >= w || py >= h) return m;
  const o = (py * w + px) * 4;
  const r = img[o], g = img[o + 1], b = img[o + 2], a = img[o + 3];
  const matches = (i: number) => {
    const p = i * 4;
    if (img[p + 3] === 0 && a === 0) return true;
    return Math.abs(img[p] - r) <= tolerance && Math.abs(img[p + 1] - g) <= tolerance
      && Math.abs(img[p + 2] - b) <= tolerance && Math.abs(img[p + 3] - a) <= tolerance;
  };
  if (!contiguous) {
    for (let i = 0; i < m.length; i++) if (matches(i)) m[i] = 255;
    return m;
  }
  // Flood fill a whole horizontal run at a time, then queue the runs that
  // touch it above and below.
  const stack = [py * w + px];
  while (stack.length) {
    const i = stack.pop()!;
    if (m[i] || !matches(i)) continue;
    const rowStart = i - (i % w), rowEnd = rowStart + w;
    let left = i, right = i + 1;
    while (left > rowStart && !m[left - 1] && matches(left - 1)) left--;
    while (right < rowEnd && !m[right] && matches(right)) right++;
    m.fill(255, left, right);
    for (const d of [-w, w]) {
      if (left + d < 0 || left + d >= m.length) continue;
      let inRun = false;
      for (let x = left + d; x < right + d; x++) {
        const ok = !m[x] && matches(x);
        if (ok && !inRun) stack.push(x);
        inRun = ok;
      }
    }
  }
  return m;
}

/** Returns null when the result is empty, which means "no selection". */
export function combineSelections(old: Bytes | null, add: Bytes, mode: CombineMode): Bytes | null {
  const out = new Uint8ClampedArray(add);
  let any = false;
  for (let i = 0; i < out.length; i++) {
    const o = old ? old[i] : 0;
    if (mode === "add") out[i] = Math.max(o, add[i]);
    else if (mode === "subtract") out[i] = Math.min(o, 255 - add[i]);
    else if (mode === "intersect") out[i] = Math.min(o, add[i]);
    if (out[i]) any = true;
  }
  return any ? out : null;
}

export function invertSelection(m: Bytes): Bytes {
  const out = new Uint8ClampedArray(m.length);
  for (let i = 0; i < m.length; i++) out[i] = 255 - m[i];
  return out;
}

/** Softens the edge. Three quick box blurs look almost the same as a Gaussian blur. */
export function featherSelection(m: Bytes, w: number, h: number, radius: number): Bytes {
  const r = Math.max(1, Math.round(radius / 2));
  let a = Float32Array.from(m), b = new Float32Array(m.length);
  for (let pass = 0; pass < 3; pass++) {
    boxBlur(a, b, w, h, 1, w, r);
    boxBlur(b, a, h, w, w, 1, r);
  }
  return Uint8ClampedArray.from(a);
}

/** Blurs `lines` lines of `n` values with a running total, so any radius costs the same. */
function boxBlur(src: Float32Array, dst: Float32Array, n: number, lines: number, step: number, lineStep: number, r: number): void {
  const size = 2 * r + 1;
  for (let l = 0; l < lines; l++) {
    const base = l * lineStep;
    const at = (i: number) => src[base + Math.min(n - 1, Math.max(0, i)) * step];
    let sum = 0;
    for (let i = -r; i <= r; i++) sum += at(i);
    for (let i = 0; i < n; i++) {
      dst[base + i * step] = sum / size;
      sum += at(i + r + 1) - at(i - r);
    }
  }
}

/** Makes a selection bigger by `radius` pixels on every side, with a slightly soft edge. */
export function growSelection(m: Bytes, w: number, h: number, radius: number): Bytes {
  if (radius <= 0) return m;
  const across = bytes(m.length), out = bytes(m.length);
  reach(m, across, w, h, 1, w, radius);
  reach(across, out, h, w, w, 1, radius);
  const soft = featherSelection(out, w, h, 2);
  for (let i = 0; i < m.length; i++) soft[i] = Math.max(soft[i], m[i]);
  return soft;
}

/** Marks everything within r of a selected pixel, along each line. */
function reach(src: Bytes, dst: Bytes, n: number, lines: number, step: number, lineStep: number, r: number): void {
  for (let l = 0; l < lines; l++) {
    const base = l * lineStep;
    let last = -Infinity;
    for (let i = 0; i < n; i++) { if (src[base + i * step] >= 128) last = i; if (i - last <= r) dst[base + i * step] = 255; }
    last = Infinity;
    for (let i = n - 1; i >= 0; i--) { if (src[base + i * step] >= 128) last = i; if (last - i <= r) dst[base + i * step] = 255; }
  }
}

export function selectionBounds(m: Bytes, w: number, h: number): Rect | null {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!m[y * w + x]) continue;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    y1 = y;
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}
