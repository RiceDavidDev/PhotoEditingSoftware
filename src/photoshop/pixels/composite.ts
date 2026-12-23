// Flattens layers on the CPU. The screen uses the GPU version, which is much
// faster. This one is used where exact pixels matter: export, merging layers,
// the magic wand and the eyedropper.
import { blendPixel } from "./blend.ts";
import { bytes, intersect } from "../model/types.ts";
import type { Bytes, Layer, Rect } from "../model/types.ts";

const STRIP = 64; // rows at a time, so a big photo doesn't need a huge float buffer

export function compositeLayers(layers: readonly Layer[], area: Rect): Bytes {
  const out = bytes(area.w * area.h * 4);
  const acc = new Float32Array(area.w * STRIP * 4); // colour * alpha, alpha
  for (let top = 0; top < area.h; top += STRIP) {
    const strip: Rect = { x: area.x, y: area.y + top, w: area.w, h: Math.min(STRIP, area.h - top) };
    acc.fill(0);
    for (const layer of layers) if (layer.visible && layer.opacity > 0) addLayer(acc, strip, layer);
    const n = strip.w * strip.h * 4, base = top * area.w * 4;
    for (let i = 0; i < n; i += 4) {
      const a = acc[i + 3];
      if (a <= 0) continue;
      const k = 255 / a;
      out[base + i] = acc[i] * k;
      out[base + i + 1] = acc[i + 1] * k;
      out[base + i + 2] = acc[i + 2] * k;
      out[base + i + 3] = a * 255;
    }
  }
  return out;
}

function addLayer(acc: Float32Array, strip: Rect, layer: Layer): void {
  const r = intersect(strip, layer);
  const mask = layer.maskEnabled ? layer.mask : null;
  const src = layer.pixels;
  for (let y = r.y; y < r.y + r.h; y++) {
    let li = (y - layer.y) * layer.w + (r.x - layer.x);
    let ai = ((y - strip.y) * strip.w + (r.x - strip.x)) * 4;
    for (let x = 0; x < r.w; x++, li++, ai += 4) {
      let as = (src[li * 4 + 3] / 255) * layer.opacity;
      if (mask) as *= mask[li] / 255;
      if (as <= 0) continue;
      let sr = src[li * 4] / 255, sg = src[li * 4 + 1] / 255, sb = src[li * 4 + 2] / 255;
      const ab = acc[ai + 3];
      if (layer.blend !== "normal" && ab > 0) {
        const m = blendPixel(layer.blend, [acc[ai] / ab, acc[ai + 1] / ab, acc[ai + 2] / ab], [sr, sg, sb]);
        // Only blend as much as there is something underneath to blend with.
        sr += (m[0] - sr) * ab; sg += (m[1] - sg) * ab; sb += (m[2] - sb) * ab;
      }
      const keep = 1 - as;
      acc[ai] = sr * as + acc[ai] * keep;
      acc[ai + 1] = sg * as + acc[ai + 1] * keep;
      acc[ai + 2] = sb * as + acc[ai + 2] * keep;
      acc[ai + 3] = as + ab * keep;
    }
  }
}
