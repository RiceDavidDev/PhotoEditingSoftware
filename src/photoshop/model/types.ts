// The data that makes up a layered image. Everything else in this folder
// either changes these objects (editor.ts) or draws them (gpu/compositor.ts).
import type { BlendMode } from "../pixels/blend.ts";
import type { Quad } from "../pixels/transform.ts";

export interface Rect { x: number; y: number; w: number; h: number }
export interface Point { x: number; y: number }

/** Bytes 0-255. "Clamped" means 300 stores as 255 and 1.6 rounds to 2. */
export type Bytes = Uint8ClampedArray<ArrayBuffer>;

/** Plain image: RGBA, sRGB, alpha not multiplied into the colour, top row first. */
export interface ImagePixels { name: string; width: number; height: number; pixels: Bytes }

/**
 * What a resized or rotated layer looked like before. The next transform starts
 * from this and not from the already changed pixels, so shrinking a layer and
 * enlarging it again brings the detail back. Painting on the layer clears it.
 */
export interface Origin {
  pixels: Bytes; mask: Bytes | null;
  w: number; h: number;
  quad: Quad; // where its corners are, measured from the layer's x, y
}

export interface Layer {
  id: number;
  name: string;
  visible: boolean;
  opacity: number; // 0..1
  blend: BlendMode;
  // Where the layer sits on the canvas. A layer may be bigger or smaller than
  // the canvas, so moving it off the edge never throws pixels away.
  x: number; y: number; w: number; h: number;
  pixels: Bytes; // w * h * 4
  mask: Bytes | null; // w * h, 255 = show, 0 = hide
  maskEnabled: boolean;
  origin: Origin | null;
}

export interface DocState {
  width: number;
  height: number;
  layers: Layer[]; // index 0 is the bottom layer
  activeId: number | null;
  /** width * height, 0-255 so edges can be partly selected. null = nothing selected. */
  selection: Bytes | null;
}

export function bytes(length: number, fill = 0): Bytes {
  const b = new Uint8ClampedArray(length);
  if (fill) b.fill(fill);
  return b;
}

export function intersect(a: Rect, b: Rect): Rect {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  return {
    x, y,
    w: Math.max(0, Math.min(a.x + a.w, b.x + b.w) - x),
    h: Math.max(0, Math.min(a.y + a.h, b.y + b.h) - y),
  };
}

export function union(a: Rect, b: Rect): Rect {
  if (!a.w || !a.h) return b;
  if (!b.w || !b.h) return a;
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}
