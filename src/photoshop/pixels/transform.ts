// Resizing, rotating and distorting.
//
// Every transform is described the same way: where the picture's four corners
// end up. That covers resize, rotate, skew and perspective with one piece of maths.
import { bytes } from "../model/types.ts";
import type { Bytes, Point, Rect } from "../model/types.ts";

/** Corners in the order top-left, top-right, bottom-right, bottom-left. */
export type Quad = [Point, Point, Point, Point];
/** 3 x 3 matrix, row by row. */
export type Matrix = number[];

export const rectQuad = (r: Rect): Quad => [{ x: r.x, y: r.y }, { x: r.x + r.w, y: r.y }, { x: r.x + r.w, y: r.y + r.h }, { x: r.x, y: r.y + r.h }];
export const mapQuad = (q: Quad, f: (p: Point) => Point): Quad => [f(q[0]), f(q[1]), f(q[2]), f(q[3])];
export const quadCenter = (q: Quad): Point => ({ x: (q[0].x + q[1].x + q[2].x + q[3].x) / 4, y: (q[0].y + q[1].y + q[2].y + q[3].y) / 4 });

export function isUpright(q: Quad): boolean {
  const same = (a: number, b: number) => Math.abs(a - b) < 1e-6;
  return (same(q[0].y, q[1].y) && same(q[1].x, q[2].x) && same(q[2].y, q[3].y) && same(q[3].x, q[0].x))
    || (same(q[0].x, q[1].x) && same(q[1].y, q[2].y) && same(q[2].x, q[3].x) && same(q[3].y, q[0].y));
}

/** Whole-pixel box around the corners. */
export function quadBounds(q: Quad): Rect {
  const xs = q.map((p) => p.x), ys = q.map((p) => p.y);
  const room = isUpright(q) ? -1e-6 : 0.5; // slanted edges are smoothed, which needs half a pixel more
  const x = Math.floor(Math.min(...xs) - room), y = Math.floor(Math.min(...ys) - room);
  return { x, y, w: Math.max(1, Math.ceil(Math.max(...xs) + room) - x), h: Math.max(1, Math.ceil(Math.max(...ys) + room) - y) };
}

/** False for shapes that can't be drawn: folded over, or squashed flat. */
export function isUsable(q: Quad): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4];
    const turn = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (!(Math.abs(turn) > 0.5)) return false;
    if (sign && Math.sign(turn) !== sign) return false;
    sign = Math.sign(turn);
  }
  return true;
}

export function apply(m: Matrix, p: Point): Point {
  const k = m[6] * p.x + m[7] * p.y + m[8];
  return { x: (m[0] * p.x + m[1] * p.y + m[2]) / k, y: (m[3] * p.x + m[4] * p.y + m[5]) / k };
}

/** The matrix that moves a w x h picture's corners onto the quad (Heckbert, 1989). */
export function quadMatrix(q: Quad, w: number, h: number): Matrix {
  const [a, b, c, d] = q;
  const sx = a.x - b.x + c.x - d.x, sy = a.y - b.y + c.y - d.y;
  let g = 0, i = 0;
  if (Math.abs(sx) > 1e-9 || Math.abs(sy) > 1e-9) { // not a parallelogram, so it needs perspective
    const x1 = b.x - c.x, x2 = d.x - c.x, y1 = b.y - c.y, y2 = d.y - c.y, det = x1 * y2 - x2 * y1;
    g = (sx * y2 - x2 * sy) / det;
    i = (x1 * sy - sx * y1) / det;
  }
  return [
    (b.x - a.x + g * b.x) / w, (d.x - a.x + i * d.x) / h, a.x,
    (b.y - a.y + g * b.y) / w, (d.y - a.y + i * d.y) / h, a.y,
    g / w, i / h, 1,
  ];
}

/** Reverses quadMatrix: canvas position back to picture position. */
export function inverseQuadMatrix(q: Quad, w: number, h: number): Matrix {
  const [a, b, c, d, e, f, g, h2, i] = quadMatrix(q, w, h);
  const m = [e * i - f * h2, c * h2 - b * i, b * f - c * e, f * g - d * i, a * i - c * g, c * d - a * f, d * h2 - e * g, b * g - a * h2, a * e - b * d];
  // Scale so the bottom row is positive inside the shape. The shader relies on it.
  const p = quadCenter(q), k = m[6] * p.x + m[7] * p.y + m[8];
  return m.map((v) => v / k);
}

/** The change that turns one quad into another, as a function on points. */
export function quadToQuad(from: Quad, to: Quad): (p: Point) => Point {
  const back = inverseQuadMatrix(from, 1, 1), out = quadMatrix(to, 1, 1);
  return (p) => apply(out, apply(back, p));
}

export type Resampler = (src: Bytes, w: number, h: number, channels: 1 | 4, quad: Quad, area: Rect) => Bytes;

/** The picture to read from and the matrix into it, halved first when shrinking a lot. */
export function prepare(src: Bytes, w: number, h: number, channels: 1 | 4, quad: Quad) {
  let data = src, dw = w, dh = h, sw = w, sh = h; // sw, sh stay exact when an odd size is halved
  const m = inverseQuadMatrix(quad, w, h);
  const at = quadCenter(quad), mid = apply(m, at), right = apply(m, { x: at.x + 1, y: at.y }), down = apply(m, { x: at.x, y: at.y + 1 });
  let shrink = Math.min(Math.hypot(right.x - mid.x, right.y - mid.y), Math.hypot(down.x - mid.x, down.y - mid.y));
  while (shrink > 4) {
    data = halve(data, dw, dh, channels);
    dw = Math.ceil(dw / 2); dh = Math.ceil(dh / 2); sw /= 2; sh /= 2; shrink /= 2;
    for (let k = 0; k < 6; k++) m[k] /= 2;
  }
  return { data, dw, dh, sw, sh, m };
}

/**
 * Redraws a picture so its corners land on `quad`, and returns the part inside
 * `area`. For each new pixel we look up where it came from:
 *  - enlarging or rotating: a smooth curve through the 4 x 4 nearest pixels (bicubic)
 *  - shrinking: the average of several samples, so fine detail doesn't turn to noise
 * The window normally uses the graphics card's version of this (gpu/resample.ts),
 * which gives the same result many times faster. This one is the fallback.
 */
export function resample(src: Bytes, w: number, h: number, channels: 1 | 4, quad: Quad, area: Rect): Bytes {
  const { data, dw, dh, sw, sh, m } = prepare(src, w, h, channels, quad);
  const out = bytes(area.w * area.h * channels);
  const maxX = dw - 1, maxY = dh - 1, wx = new Float64Array(4), wy = new Float64Array(4);
  let r = 0, g = 0, b = 0, a = 0;
  const take = (i: number, k: number) => {
    if (channels === 1) { a += data[i] * k; return; }
    // Colour counts in proportion to its alpha, so clear pixels don't darken edges.
    const o = i * 4, ka = data[o + 3] * k;
    r += data[o] * ka; g += data[o + 1] * ka; b += data[o + 2] * ka; a += ka;
  };
  const bilinear = (x: number, y: number, k: number) => {
    x -= 0.5; y -= 0.5;
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    const xa = x0 < 0 ? 0 : x0 > maxX ? maxX : x0, xb = x0 + 1 < 0 ? 0 : x0 + 1 > maxX ? maxX : x0 + 1;
    const ya = (y0 < 0 ? 0 : y0 > maxY ? maxY : y0) * dw, yb = (y0 + 1 < 0 ? 0 : y0 + 1 > maxY ? maxY : y0 + 1) * dw;
    take(ya + xa, k * (1 - fx) * (1 - fy)); take(ya + xb, k * fx * (1 - fy));
    take(yb + xa, k * (1 - fx) * fy); take(yb + xb, k * fx * fy);
  };
  const bicubic = (x: number, y: number) => {
    x -= 0.5; y -= 0.5;
    const x0 = Math.floor(x), y0 = Math.floor(y);
    cubic(x - x0, wx); cubic(y - y0, wy);
    for (let j = 0; j < 4; j++) {
      if (wy[j] === 0) continue;
      const yy = y0 - 1 + j, row = (yy < 0 ? 0 : yy > maxY ? maxY : yy) * dw;
      for (let i = 0; i < 4; i++) {
        if (wx[i] === 0) continue;
        const xx = x0 - 1 + i;
        take(row + (xx < 0 ? 0 : xx > maxX ? maxX : xx), wx[i] * wy[j]);
      }
    }
  };

  for (let y = 0; y < area.h; y++) for (let x = 0; x < area.w; x++) {
    const px = area.x + x + 0.5, py = area.y + y + 0.5, k = m[6] * px + m[7] * py + m[8];
    if (k <= 0) continue;
    const u = (m[0] * px + m[1] * py + m[2]) / k, v = (m[3] * px + m[4] * py + m[5]) / k;
    // How far one step on the canvas moves in the picture.
    const ux = (m[0] - m[6] * u) / k, uy = (m[1] - m[7] * u) / k, vx = (m[3] - m[6] * v) / k, vy = (m[4] - m[7] * v) / k;
    const gu = Math.sqrt(ux * ux + uy * uy), gv = Math.sqrt(vx * vx + vy * vy);
    let cover = 1; // how much of this pixel is inside the shape, for smooth edges
    if (channels === 4) {
      cover = part(u / gu + 0.5) * part((sw - u) / gu + 0.5) * part(v / gv + 0.5) * part((sh - v) / gv + 0.5);
      if (cover <= 0) continue;
    }
    r = g = b = a = 0;
    const n = Math.min(8, Math.ceil(Math.max(Math.sqrt(ux * ux + vx * vx), Math.sqrt(uy * uy + vy * vy)) - 1e-6));
    if (n <= 1) bicubic(u, v);
    else for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const ox = (i + 0.5) / n - 0.5, oy = (j + 0.5) / n - 0.5;
      bilinear(u + ux * ox + uy * oy, v + vx * ox + vy * oy, 1 / (n * n));
    }
    const o = (y * area.w + x) * channels;
    if (channels === 1) out[o] = a;
    else if (a > 0) { out[o] = r / a; out[o + 1] = g / a; out[o + 2] = b / a; out[o + 3] = a * cover; }
  }
  return out;
}

const part = (v: number) => (v < 1e-9 ? 0 : v > 1 - 1e-9 ? 1 : v);

/** Catmull-Rom weights. At t = 0 this is exactly the original pixel. */
function cubic(t: number, out: Float64Array): void {
  if (t < 1e-9) { out[0] = 0; out[1] = 1; out[2] = 0; out[3] = 0; return; }
  const t2 = t * t, t3 = t2 * t;
  out[0] = (-t3 + 2 * t2 - t) / 2;
  out[1] = (3 * t3 - 5 * t2 + 2) / 2;
  out[2] = (-3 * t3 + 4 * t2 + t) / 2;
  out[3] = (t3 - t2) / 2;
}

function halve(src: Bytes, w: number, h: number, channels: 1 | 4): Bytes {
  const hw = Math.ceil(w / 2), hh = Math.ceil(h / 2), out = bytes(hw * hh * channels);
  for (let y = 0; y < hh; y++) for (let x = 0; x < hw; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let k = 0; k < 4; k++) {
      const i = Math.min(h - 1, y * 2 + (k >> 1)) * w + Math.min(w - 1, x * 2 + (k & 1));
      if (channels === 1) { a += src[i]; continue; }
      const s = src[i * 4 + 3];
      r += src[i * 4] * s; g += src[i * 4 + 1] * s; b += src[i * 4 + 2] * s; a += s;
    }
    const o = (y * hw + x) * channels;
    if (channels === 1) out[o] = a / 4;
    else if (a) { out[o] = r / a; out[o + 1] = g / a; out[o + 2] = b / a; out[o + 3] = a / 4; }
  }
  return out;
}

/** The box around everything that isn't fully clear, or null if all of it is. */
export function contentBounds(p: Bytes, w: number, h: number): Rect | null {
  const rowHas = (y: number) => { for (let i = y * w * 4 + 3, end = i + w * 4; i < end; i += 4) if (p[i]) return true; return false; };
  let y0 = 0, y1 = h - 1;
  while (y0 < h && !rowHas(y0)) y0++;
  if (y0 === h) return null;
  while (!rowHas(y1)) y1--;
  let x0 = w, x1 = -1;
  for (let y = y0; y <= y1; y++) {
    const row = y * w * 4 + 3;
    for (let x = 0; x < x0; x++) if (p[row + x * 4]) { x0 = x; break; }
    for (let x = w - 1; x > x1; x--) if (p[row + x * 4]) { x1 = x; break; }
  }
  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}
