// Brush strokes.
//
// A stroke is a trail of overlapping round "dabs". Flow is how much paint each
// dab adds, and builds up where dabs overlap. Opacity is a ceiling on the whole
// stroke. To make that work, dabs build up in a separate coverage buffer, and
// the layer is then recalculated from its pixels as they were BEFORE the stroke.
import { PatchRecorder, TILE } from "../model/history.ts";
import type { Patch, Tile } from "../model/history.ts";
import { intersect, union } from "../model/types.ts";
import type { Bytes, Rect } from "../model/types.ts";

export interface BrushSettings {
  size: number; // diameter in image pixels
  hardness: number; // 0..1
  opacity: number; // 0..1
  flow: number; // 0..1
  pressureSize: boolean; // a pen pressed lightly paints thinner
}

export interface StrokeTarget {
  buffer: Bytes; width: number; height: number;
  channels: 1 | 4; // 1 = a mask, 4 = layer pixels
  x: number; y: number; // where the buffer sits on the canvas
}

/** For a mask, only color[0] is used. "erase" makes layer pixels transparent. */
export type Paint = { kind: "color"; color: readonly [number, number, number] } | { kind: "erase" };

export interface SelectionClip { mask: Bytes; width: number; height: number }

/** Dab strength at distance d from its centre: solid core, then a smooth fade. */
export function falloff(d: number, radius: number, hardness: number): number {
  // Even a hard brush fades over about 1 px, otherwise its edge looks jagged.
  const outer = radius + 0.5;
  const inner = Math.min(radius * hardness, outer - 1);
  if (d >= outer) return 0;
  if (d <= inner) return 1;
  const t = (outer - d) / (outer - inner);
  return t * t * (3 - 2 * t);
}

const FULL = 65535;

export class Stroke {
  private readonly target: StrokeTarget;
  private readonly settings: BrushSettings;
  private readonly paint: Paint;
  private readonly clip: SelectionClip | null;
  private readonly recorder: PatchRecorder;
  private readonly coverage = new Map<Tile, Uint16Array>();
  private last: { x: number; y: number; p: number } | null = null;
  private untilNext = 0;

  constructor(target: StrokeTarget, settings: BrushSettings, paint: Paint, clip: SelectionClip | null) {
    this.target = target; this.settings = settings; this.paint = paint; this.clip = clip;
    this.recorder = new PatchRecorder(target.buffer, target.width, target.height, target.channels);
  }

  /** Continues the stroke to a canvas position. Returns the changed area of the buffer. */
  lineTo(canvasX: number, canvasY: number, pressure = 1): Rect {
    const p = this.settings.pressureSize ? Math.max(0.05, pressure) : 1;
    const x = canvasX - this.target.x, y = canvasY - this.target.y;
    let dirty: Rect = { x: 0, y: 0, w: 0, h: 0 };
    if (!this.last) {
      dirty = this.dab(x, y, p);
      this.untilNext = this.spacing(p);
    } else {
      const from = this.last;
      const length = Math.hypot(x - from.x, y - from.y);
      let at = this.untilNext;
      while (at <= length) {
        const t = at / length;
        const dp = from.p + (p - from.p) * t;
        dirty = union(dirty, this.dab(from.x + (x - from.x) * t, from.y + (y - from.y) * t, dp));
        at += this.spacing(dp);
      }
      this.untilNext = at - length;
    }
    this.last = { x, y, p };
    if (dirty.w && dirty.h) this.repaint(dirty);
    return dirty;
  }

  finish(): Patch { return this.recorder.finish(); }

  private spacing(p: number): number { return Math.max(0.5, this.settings.size * p * 0.1); }

  private dab(cx: number, cy: number, p: number): Rect {
    const radius = (this.settings.size * p) / 2;
    const reach = radius + 1;
    const x0 = Math.floor(cx - reach), y0 = Math.floor(cy - reach);
    const area = intersect(
      { x: x0, y: y0, w: Math.ceil(cx + reach) - x0, h: Math.ceil(cy + reach) - y0 },
      { x: 0, y: 0, w: this.target.width, h: this.target.height },
    );
    for (const tile of this.recorder.touch(area)) {
      let cov = this.coverage.get(tile);
      if (!cov) this.coverage.set(tile, (cov = new Uint16Array(tile.w * tile.h)));
      const r = intersect(area, tile);
      for (let y = r.y; y < r.y + r.h; y++) {
        const dy = y + 0.5 - cy;
        let i = (y - tile.y) * tile.w + (r.x - tile.x);
        for (let x = r.x; x < r.x + r.w; x++, i++) {
          const dx = x + 0.5 - cx;
          const f = falloff(Math.sqrt(dx * dx + dy * dy), radius, this.settings.hardness) * this.settings.flow;
          if (f > 0) cov[i] = Math.round(cov[i] + (FULL - cov[i]) * f);
        }
      }
    }
    return area;
  }

  private repaint(dirty: Rect): void {
    const { buffer, width, channels, x: ox, y: oy } = this.target;
    const { clip, paint } = this;
    for (const tile of this.recorder.touch(dirty)) {
      const cov = this.coverage.get(tile);
      if (!cov) continue;
      const r = intersect(dirty, tile);
      for (let y = r.y; y < r.y + r.h; y++) {
        for (let x = r.x; x < r.x + r.w; x++) {
          const ti = (y - tile.y) * tile.w + (x - tile.x);
          if (!cov[ti]) continue;
          const a = (cov[ti] / FULL) * this.settings.opacity * clipAt(clip, x + ox, y + oy);
          const i = (y * width + x) * channels;
          if (channels === 1) {
            const v = paint.kind === "color" ? paint.color[0] : 0;
            buffer[i] = tile.before[ti] + (v - tile.before[ti]) * a;
          } else if (paint.kind === "erase") {
            buffer[i + 3] = tile.before[ti * 4 + 3] * (1 - a);
          } else {
            paintOver(buffer, i, tile.before, ti * 4, paint.color, a);
          }
        }
      }
    }
  }
}

function clipAt(clip: SelectionClip | null, x: number, y: number): number {
  if (!clip) return 1;
  if (x < 0 || y < 0 || x >= clip.width || y >= clip.height) return 0;
  return clip.mask[y * clip.width + x] / 255;
}

/** Puts a colour with strength `a` over an existing pixel ("source-over"). */
export function paintOver(out: Bytes, o: number, before: Bytes, b: number, c: readonly number[], a: number): void {
  const under = (before[b + 3] / 255) * (1 - a);
  const total = a + under;
  if (total <= 0) return;
  for (let k = 0; k < 3; k++) out[o + k] = (c[k] * a + before[b + k] * under) / total;
  out[o + 3] = total * 255;
}

/** Fill or erase everything inside the selection (or the whole layer) in one go. */
export function fillTarget(target: StrokeTarget, paint: Paint, clip: SelectionClip | null): Patch {
  const rec = new PatchRecorder(target.buffer, target.width, target.height, target.channels);
  for (let ty = 0; ty < target.height; ty += TILE) for (let tx = 0; tx < target.width; tx += TILE) {
    const w = Math.min(TILE, target.width - tx), h = Math.min(TILE, target.height - ty);
    let tile: Tile | null = null;
    for (let y = ty; y < ty + h; y++) for (let x = tx; x < tx + w; x++) {
      const a = clipAt(clip, x + target.x, y + target.y);
      if (a <= 0) continue;
      tile ??= rec.touch({ x: tx, y: ty, w, h })[0];
      const ti = (y - ty) * w + (x - tx), i = (y * target.width + x) * target.channels;
      if (target.channels === 1) {
        const v = paint.kind === "color" ? paint.color[0] : 0;
        target.buffer[i] = tile.before[ti] + (v - tile.before[ti]) * a;
      } else if (paint.kind === "erase") target.buffer[i + 3] = tile.before[ti * 4 + 3] * (1 - a);
      else paintOver(target.buffer, i, tile.before, ti * 4, paint.color, a);
    }
  }
  return rec.finish();
}
