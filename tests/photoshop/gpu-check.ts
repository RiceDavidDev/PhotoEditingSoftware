// Runs in a browser window, not in Node. Draws the same layers with the GPU
// and with the CPU code, and reports the largest difference for each blend mode.
import { Compositor } from "../../src/photoshop/gpu/compositor.ts";
import { Editor } from "../../src/photoshop/model/editor.ts";
import { bytes } from "../../src/photoshop/model/types.ts";
import { BLEND_MODES } from "../../src/photoshop/pixels/blend.ts";

import { quadBounds, rectQuad, resample } from "../../src/photoshop/pixels/transform.ts";
import type { Quad } from "../../src/photoshop/pixels/transform.ts";

const N = 128;
let seed = 11;
const rnd = (n: number) => (seed = (seed * 16807) % 2147483647) % n;
const noise = (alpha: () => number) => {
  const p = bytes(N * N * 4);
  for (let i = 0; i < p.length; i += 4) { p[i] = rnd(256); p[i + 1] = rnd(256); p[i + 2] = rnd(256); p[i + 3] = alpha(); }
  return p;
};

// Partly clear pixels lose a little colour precision on upload, which steep modes
// such as vivid light magnify. checkGpu(true) uses solid pixels to rule that out.
export function checkGpu(solid = false): { mode: string; worst: number; over2: number }[] {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = N;
  const gpu = new Compositor(canvas, () => {});
  const alpha = () => (solid ? 255 : 128 + rnd(128));
  return BLEND_MODES.map((mode) => {
    const e = Editor.fromImage({ name: "", width: N, height: N, pixels: noise(alpha) });
    e.placeImage({ name: "", width: N, height: N, pixels: noise(alpha) });
    e.addMask();
    e.beginStroke({ size: 60, hardness: 0, opacity: 0.8, flow: 1, pressureSize: false }, [0, 0, 0]);
    e.strokeTo(20, 20, 1); e.strokeTo(100, 90, 1); e.endStroke();
    e.setProps(e.active!.id, { blend: mode, opacity: 0.7 });
    e.moveBy(7, -5);
    gpu.composite(e.state, { zoom: 1, panX: 0, panY: 0 });
    const a = gpu.readBack(), b = e.flatten();
    let worst = 0, over2 = 0;
    for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); worst = Math.max(worst, d); if (d > 2) over2++; }
    return { mode, worst, over2 };
  });
}

/** Compares the two versions of resample, and times a 24 megapixel rotation. */
export function checkResample(): { name: string; worst: number; over2: number }[] {
  const canvas = document.createElement("canvas"), gpu = new Compositor(canvas, () => {});
  const turn = (a: number, k: number): Quad => rectQuad({ x: -64 * k, y: -64 * k, w: 128 * k, h: 128 * k }).map((p) => ({ x: p.x * Math.cos(a) - p.y * Math.sin(a) + 90, y: p.x * Math.sin(a) + p.y * Math.cos(a) + 70 })) as Quad;
  const cases: [string, Quad][] = [
    ["same size", rectQuad({ x: 3, y: 4, w: N, h: N })], ["quarter turn", turn(Math.PI / 2, 1).map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) })) as Quad],
    ["rotate", turn(0.4, 1)], ["rotate and enlarge", turn(1.1, 2.7)], ["shrink", turn(0, 0.37)], ["shrink a lot", turn(0.2, 0.06)],
    ["perspective", [{ x: 10, y: 5 }, { x: 190, y: 40 }, { x: 160, y: 170 }, { x: 5, y: 120 }]],
  ];
  const clear = noise(() => 40 + rnd(216)), mask = bytes(N * N);
  for (let i = 0; i < mask.length; i++) mask[i] = rnd(256);
  return cases.flatMap(([name, quad]) => ([[clear, 4], [mask, 1]] as const).map(([src, channels]) => {
    const area = quadBounds(quad), a = gpu.resample(src, N, N, channels, quad, area), b = resample(src, N, N, channels, quad, area);
    let worst = 0, over2 = 0;
    for (let i = 0; i < a.length; i++) {
      if (channels === 4 && i % 4 < 3 && b[i - (i % 4) + 3] < 20) continue; // the colour of nearly clear pixels doesn't show
      const d = Math.abs(a[i] - b[i]);
      worst = Math.max(worst, d);
      if (d > 2) over2++;
    }
    return { name: `${name}, ${channels === 4 ? "colour" : "mask"}`, worst, over2 };
  }));
}

export function timeResample(): number {
  const gpu = new Compositor(document.createElement("canvas"), () => {}), w = 6000, h = 4000, c = Math.cos(0.17), s = Math.sin(0.17);
  const quad = rectQuad({ x: 0, y: 0, w, h }).map((p) => ({ x: p.x * c - p.y * s, y: p.x * s + p.y * c })) as Quad, src = bytes(w * h * 4, 200);
  const start = performance.now();
  gpu.resample(src, w, h, 4, quad, quadBounds(quad));
  return performance.now() - start;
}
