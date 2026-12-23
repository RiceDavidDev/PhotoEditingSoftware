// Undo and redo.
//
// Copying the whole document for each step would use gigabytes, so a step has
// two cheap parts:
//   1. The layer list before and after. This copies names, opacity and so on,
//      and only points at the pixel buffers.
//   2. Patches: for edits that change a buffer in place (a brush stroke), the
//      256 px tiles that were touched, before and after.
import { intersect } from "./types.ts";
import type { Bytes, DocState, Rect } from "./types.ts";

export const TILE = 256;

export interface Tile extends Rect { before: Bytes; after: Bytes | null }
export interface Patch { buffer: Bytes; width: number; channels: number; tiles: Tile[] }

/** Saves each tile the first time an edit is about to touch it. */
export class PatchRecorder {
  readonly buffer: Bytes;
  readonly width: number;
  readonly height: number;
  readonly channels: number;
  private readonly tiles = new Map<number, Tile>();

  constructor(buffer: Bytes, width: number, height: number, channels: number) {
    this.buffer = buffer; this.width = width; this.height = height; this.channels = channels;
  }

  /** Returns the tiles under `area`, saving any that are new. */
  touch(area: Rect): Tile[] {
    const r = intersect(area, { x: 0, y: 0, w: this.width, h: this.height });
    const found: Tile[] = [];
    if (!r.w || !r.h) return found;
    const cols = Math.ceil(this.width / TILE);
    for (let ty = Math.floor(r.y / TILE); ty * TILE < r.y + r.h; ty++) {
      for (let tx = Math.floor(r.x / TILE); tx * TILE < r.x + r.w; tx++) {
        const key = ty * cols + tx;
        let t = this.tiles.get(key);
        if (!t) {
          const x = tx * TILE, y = ty * TILE;
          const box = { x, y, w: Math.min(TILE, this.width - x), h: Math.min(TILE, this.height - y) };
          t = { ...box, before: copyOut(this, box), after: null };
          this.tiles.set(key, t);
        }
        found.push(t);
      }
    }
    return found;
  }

  finish(): Patch {
    const tiles = [...this.tiles.values()];
    for (const t of tiles) t.after = copyOut(this, t);
    return { buffer: this.buffer, width: this.width, channels: this.channels, tiles };
  }
}

type Surface = { buffer: Bytes; width: number; channels: number };

function copyOut(s: Surface, r: Rect): Bytes {
  const row = r.w * s.channels;
  const out = new Uint8ClampedArray(row * r.h);
  for (let y = 0; y < r.h; y++) {
    const from = ((r.y + y) * s.width + r.x) * s.channels;
    out.set(s.buffer.subarray(from, from + row), y * row);
  }
  return out;
}

function copyIn(s: Surface, r: Rect, data: Bytes): void {
  const row = r.w * s.channels;
  for (let y = 0; y < r.h; y++) {
    s.buffer.set(data.subarray(y * row, (y + 1) * row), ((r.y + y) * s.width + r.x) * s.channels);
  }
}

/** Copies the layer list but shares the pixel buffers. */
export function snapshot(s: DocState): DocState {
  return { ...s, layers: s.layers.map((l) => ({ ...l })) };
}

interface Step { label: string; mergeKey: string | null; before: DocState; after: DocState; patches: Patch[]; cost: number }

export class History {
  private undoStack: Step[] = [];
  private redoStack: Step[] = [];
  private readonly maxBytes: number;

  constructor(maxBytes = 1024 ** 3) { this.maxBytes = maxBytes; }

  get undoLabel(): string | null { return this.undoStack.at(-1)?.label ?? null; }
  get redoLabel(): string | null { return this.redoStack.at(-1)?.label ?? null; }

  /** Steps in a row with the same mergeKey become one, so dragging a slider is one undo. */
  push(label: string, before: DocState, after: DocState, patches: Patch[], mergeKey: string | null = null): void {
    this.redoStack = [];
    const top = this.undoStack.at(-1);
    if (top && mergeKey && top.mergeKey === mergeKey) { top.after = after; return; }
    this.undoStack.push({ label, mergeKey, before, after, patches, cost: stepCost(before, after, patches) });
    let total = this.undoStack.reduce((sum, s) => sum + s.cost, 0);
    while (total > this.maxBytes && this.undoStack.length > 1) total -= this.undoStack.shift()!.cost;
  }

  /** Stops the next push from merging into the last step. */
  seal(): void { const top = this.undoStack.at(-1); if (top) top.mergeKey = null; }

  undo(changed: (b: Bytes, r: Rect) => void): DocState | null {
    const step = this.undoStack.pop();
    if (!step) return null;
    apply(step, "before", changed);
    this.redoStack.push(step);
    return snapshot(step.before);
  }

  redo(changed: (b: Bytes, r: Rect) => void): DocState | null {
    const step = this.redoStack.pop();
    if (!step) return null;
    apply(step, "after", changed);
    this.undoStack.push(step);
    return snapshot(step.after);
  }
}

function apply(step: Step, side: "before" | "after", changed: (b: Bytes, r: Rect) => void): void {
  for (const p of step.patches) {
    for (const t of p.tiles) { copyIn(p, t, t[side]!); changed(p.buffer, t); }
  }
}

/** Rough memory a step keeps alive: its patches, plus buffers only one side uses. */
function stepCost(before: DocState, after: DocState, patches: Patch[]): number {
  let n = 0;
  for (const p of patches) for (const t of p.tiles) n += t.before.length * 2;
  const buffers = (s: DocState) => new Set([s.selection, ...s.layers.flatMap((l) => [l.pixels, l.mask, l.origin?.pixels, l.origin?.mask])]);
  const a = buffers(before), b = buffers(after);
  for (const x of a) if (x && !b.has(x)) n += x.length;
  for (const x of b) if (x && !a.has(x)) n += x.length;
  return n;
}
