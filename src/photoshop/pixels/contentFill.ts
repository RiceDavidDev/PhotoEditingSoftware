// Content-aware fill: rebuilds a selected area out of the picture around it.
//
// The idea: every small patch (7 x 7 pixels) that touches the hole should look
// like some patch elsewhere in the picture. So we repeat two steps:
//   1. Search: for each patch touching the hole, find its best lookalike outside.
//   2. Vote: each hole pixel becomes the average of what those lookalikes suggest.
// Doing this on a tiny copy first settles the big shapes. Each larger copy then
// adds detail. The fast search is "PatchMatch" (Barnes et al., 2009), and the
// repeat-and-vote method comes from Wexler et al. (2007).
import type { Bytes } from "../model/types.ts";

export interface FillInput {
  width: number;
  height: number;
  rgba: Bytes;
  /** width * height. Anything above 0 is rebuilt. */
  hole: Bytes;
}

const R = 3; // patch radius: 3 means 7 x 7 pixels
const SEARCH_LIMIT = 250_000; // patches. Above this, a level only copies, without searching

interface Level {
  w: number; h: number;
  rgb: Float32Array; // w * h * 3
  hole: Uint8Array;
  bad: Uint8Array; // can't be copied from: in the hole, or see-through
}

/** Returns new RGBA pixels. Only hole pixels differ from the input. */
export function contentFill(input: FillInput, progress: (done: number) => void = () => {}): Bytes {
  const levels = [firstLevel(input)];
  if (!sources(levels[0]).length) throw new Error("There isn't enough picture around the selection to fill it from. Try a smaller selection.");
  // Halve the picture until the hole is only a few pixels across.
  for (;;) {
    const last = levels[levels.length - 1];
    if (holeSize(last) <= 8 || Math.min(last.w, last.h) < 32) break;
    const next = halve(last);
    if (sources(next).length < 50) break;
    levels.push(next);
  }

  const random = makeRandom(1); // fixed seed, so the same selection always gives the same result
  let match: Int32Array | null = null;
  for (let i = levels.length - 1; i >= 0; i--) {
    const level = levels[i], from = sources(level), targets = patchesTouchingHole(level);
    const trust = distanceTrust(level);
    if (match) match = enlarge(match, levels[i + 1], level, targets, from, random);
    else {
      smoothStart(level);
      match = new Int32Array(level.w * level.h).fill(-1);
      for (const p of targets) match[p] = from[random(from.length)];
    }
    const cost = new Float32Array(level.w * level.h);
    const ok = new Uint8Array(level.w * level.h);
    for (const s of from) ok[s] = 1;
    const measure = () => { for (const p of targets) cost[p] = difference(level, p, match![p], Infinity); };

    if (i < levels.length - 1) { measure(); vote(level, targets, match, cost, trust); }
    const rounds = targets.length > SEARCH_LIMIT ? 0 : i === levels.length - 1 ? 12 : Math.max(2, 2 + i * 2);
    for (let round = 0; round < rounds; round++) {
      measure();
      search(level, targets, match, cost, ok, random);
      vote(level, targets, match, cost, trust);
      progress((levels.length - 1 - i + (round + 1) / rounds) / levels.length);
    }
  }

  const out = new Uint8ClampedArray(input.rgba), { rgb, hole } = levels[0];
  for (let p = 0; p < hole.length; p++) {
    if (!hole[p]) continue;
    out[p * 4] = rgb[p * 3]; out[p * 4 + 1] = rgb[p * 3 + 1]; out[p * 4 + 2] = rgb[p * 3 + 2]; out[p * 4 + 3] = 255;
  }
  return out;
}

// ---- levels -----------------------------------------------------------------

function firstLevel({ width: w, height: h, rgba, hole }: FillInput): Level {
  const l: Level = { w, h, rgb: new Float32Array(w * h * 3), hole: new Uint8Array(w * h), bad: new Uint8Array(w * h) };
  for (let p = 0; p < w * h; p++) {
    for (let k = 0; k < 3; k++) l.rgb[p * 3 + k] = rgba[p * 4 + k];
    l.hole[p] = hole[p] ? 1 : 0;
    l.bad[p] = hole[p] || rgba[p * 4 + 3] < 255 ? 1 : 0;
  }
  return l;
}

/** Half-size copy. Averages only real pixels, so the hole's old colour never leaks out. */
function halve(a: Level): Level {
  const w = Math.ceil(a.w / 2), h = Math.ceil(a.h / 2);
  const b: Level = { w, h, rgb: new Float32Array(w * h * 3), hole: new Uint8Array(w * h), bad: new Uint8Array(w * h) };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = y * w + x;
    let n = 0;
    for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
      const p = Math.min(a.h - 1, y * 2 + dy) * a.w + Math.min(a.w - 1, x * 2 + dx);
      if (a.hole[p]) b.hole[o] = 1;
      if (a.bad[p]) { b.bad[o] = 1; continue; }
      n++;
      for (let k = 0; k < 3; k++) b.rgb[o * 3 + k] += a.rgb[p * 3 + k];
    }
    if (n) for (let k = 0; k < 3; k++) b.rgb[o * 3 + k] /= n;
  }
  return b;
}

/** The longer side of the box around the hole. */
function holeSize(l: Level): number {
  let x0 = l.w, x1 = -1, y0 = l.h, y1 = -1;
  for (let p = 0; p < l.hole.length; p++) if (l.hole[p]) {
    const x = p % l.w, y = (p - x) / l.w;
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  return Math.max(x1 - x0, y1 - y0) + 1;
}

/** Marks every pixel within R of a marked one. */
function spread(m: Uint8Array, w: number, h: number): Uint8Array {
  const a = new Uint8Array(m.length), b = new Uint8Array(m.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (m[y * w + x]) a.fill(1, y * w + Math.max(0, x - R), y * w + Math.min(w, x + R + 1));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (a[y * w + x]) for (let j = Math.max(0, y - R); j <= Math.min(h - 1, y + R); j++) b[j * w + x] = 1;
  return b;
}

/** Centres of patches that are fully inside the picture and clear of the hole. */
function sources(l: Level): Int32Array {
  const near = spread(l.bad, l.w, l.h), out: number[] = [];
  for (let y = R; y < l.h - R; y++) for (let x = R; x < l.w - R; x++) if (!near[y * l.w + x]) out.push(y * l.w + x);
  return Int32Array.from(out);
}

function patchesTouchingHole(l: Level): Int32Array {
  const near = spread(l.hole, l.w, l.h), out: number[] = [];
  for (let p = 0; p < near.length; p++) if (near[p]) out.push(p);
  return Int32Array.from(out);
}

/** Patches near the hole's edge contain real pixels, so their votes count for more. */
function distanceTrust(l: Level): Float32Array {
  const d = new Float32Array(l.w * l.h);
  const step = (p: number, q: number, by: number) => { if (d[q] + by < d[p]) d[p] = d[q] + by; };
  for (let p = 0; p < d.length; p++) d[p] = l.hole[p] ? 1e6 : 0;
  for (let y = 0; y < l.h; y++) for (let x = 0; x < l.w; x++) {
    const p = y * l.w + x;
    if (x > 0) step(p, p - 1, 1);
    if (y > 0) step(p, p - l.w, 1);
  }
  for (let y = l.h - 1; y >= 0; y--) for (let x = l.w - 1; x >= 0; x--) {
    const p = y * l.w + x;
    if (x < l.w - 1) step(p, p + 1, 1);
    if (y < l.h - 1) step(p, p + l.w, 1);
  }
  for (let p = 0; p < d.length; p++) d[p] = Math.pow(1.3, -Math.min(d[p], 60));
  return d;
}

/** First guess on the smallest copy: colours flow in from the edge of the hole. */
function smoothStart(l: Level): void {
  const known = Uint8Array.from(l.bad, (b) => (b ? 0 : 1));
  let todo: number[] = [];
  for (let p = 0; p < l.hole.length; p++) if (l.hole[p]) todo.push(p);
  while (todo.length) {
    const ready: number[] = [], later: number[] = [];
    for (const p of todo) {
      const x = p % l.w;
      const near = [x > 0 ? p - 1 : -1, x < l.w - 1 ? p + 1 : -1, p - l.w, p + l.w].filter((q) => q >= 0 && q < known.length && known[q]);
      if (!near.length) { later.push(p); continue; }
      for (let k = 0; k < 3; k++) l.rgb[p * 3 + k] = near.reduce((s, q) => s + l.rgb[q * 3 + k], 0) / near.length;
      ready.push(p);
    }
    if (!ready.length) break;
    for (const p of ready) known[p] = 1;
    todo = later;
  }
}

/** Carries the lookalikes from a small copy over to one twice the size. */
function enlarge(small: Int32Array, a: Level, b: Level, targets: Int32Array, from: Int32Array, random: (n: number) => number): Int32Array {
  const out = new Int32Array(b.w * b.h).fill(-1), ok = new Uint8Array(b.w * b.h);
  for (const s of from) ok[s] = 1;
  for (const p of targets) {
    const x = p % b.w, y = (p - x) / b.w;
    const m = small[(y >> 1) * a.w + (x >> 1)];
    let q = -1;
    if (m >= 0) {
      const mx = m % a.w, my = (m - mx) / a.w;
      q = (my * 2 + (y & 1)) * b.w + mx * 2 + (x & 1);
    }
    out[p] = q >= 0 && q < ok.length && ok[q] ? q : from[random(from.length)];
  }
  return out;
}

// ---- search and vote ----------------------------------------------------------

/** How different two patches look. Stops early once it is worse than `limit`. */
function difference(l: Level, p: number, q: number, limit: number): number {
  const { w, h, rgb } = l, px = p % w, py = (p - px) / w;
  const x0 = Math.max(-R, -px), x1 = Math.min(R, w - 1 - px), y0 = Math.max(-R, -py), y1 = Math.min(R, h - 1 - py);
  let sum = 0;
  for (let dy = y0; dy <= y1; dy++) {
    let a = (p + dy * w + x0) * 3, b = (q + dy * w + x0) * 3;
    for (const end = a + (x1 - x0 + 1) * 3; a < end; a++, b++) { const d = rgb[a] - rgb[b]; sum += d * d; }
    if (sum >= limit) return sum;
  }
  return sum;
}

function search(l: Level, targets: Int32Array, match: Int32Array, cost: Float32Array, ok: Uint8Array, random: (n: number) => number): void {
  const { w, h } = l, n = targets.length;
  const attempt = (p: number, q: number) => {
    if (q === match[p]) return;
    const c = difference(l, p, q, cost[p]);
    if (c < cost[p]) { cost[p] = c; match[p] = q; }
  };
  for (let pass = 0; pass < 4; pass++) {
    const forward = pass % 2 === 0, d = forward ? 1 : -1;
    for (let i = 0; i < n; i++) {
      const p = targets[forward ? i : n - 1 - i], x = p % w;
      // If my neighbour found a good match, the spot beside it is likely good for me.
      const side = x - d >= 0 && x - d < w ? match[p - d] : -1;
      if (side >= 0 && ok[side + d]) attempt(p, side + d);
      const above = p - d * w;
      if (above >= 0 && above < match.length && match[above] >= 0) {
        const q = match[above] + d * w;
        if (q >= 0 && q < ok.length && ok[q]) attempt(p, q);
      }
      // Also try random spots, first anywhere and then closer to the best so far.
      for (let reach = Math.max(w, h); reach >= 1; reach >>= 1) {
        const m = match[p], mx = m % w, my = (m - mx) / w;
        const qx = mx + random(2 * reach + 1) - reach, qy = my + random(2 * reach + 1) - reach;
        if (qx >= R && qy >= R && qx < w - R && qy < h - R && ok[qy * w + qx]) attempt(p, qy * w + qx);
      }
    }
  }
}

function vote(l: Level, targets: Int32Array, match: Int32Array, cost: Float32Array, trust: Float32Array): void {
  const { w, h, rgb, hole } = l;
  // Good matches should outvote poor ones. "Good" is relative to this picture.
  const sorted = Float32Array.from(targets, (p) => cost[p]).sort();
  const typical = Math.max(1, sorted[Math.floor(sorted.length * 0.75)]);
  const sum = new Float32Array(w * h * 3), weight = new Float32Array(w * h);
  for (const p of targets) {
    const k = trust[p] * Math.exp(-cost[p] / (0.5 * typical)) + 1e-12;
    const px = p % w, py = (p - px) / w, shift = match[p] - p;
    for (let y = Math.max(0, py - R); y <= Math.min(h - 1, py + R); y++) for (let x = Math.max(0, px - R); x <= Math.min(w - 1, px + R); x++) {
      const o = y * w + x;
      if (!hole[o]) continue;
      const s = (o + shift) * 3;
      weight[o] += k;
      sum[o * 3] += rgb[s] * k; sum[o * 3 + 1] += rgb[s + 1] * k; sum[o * 3 + 2] += rgb[s + 2] * k;
    }
  }
  for (let o = 0; o < weight.length; o++) if (weight[o] > 0) for (let c = 0; c < 3; c++) rgb[o * 3 + c] = sum[o * 3 + c] / weight[o];
}

/** A small repeatable random number maker: random(n) gives 0 to n - 1. */
function makeRandom(seed: number): (n: number) => number {
  let s = seed;
  return (n) => {
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
    return (s >>> 0) % n;
  };
}
