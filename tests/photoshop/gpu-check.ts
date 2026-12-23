// Runs in a browser window, not in Node. Draws the same layers with the GPU
// and with the CPU code, and reports the largest difference for each blend mode.
import { Compositor } from "../../src/photoshop/gpu/compositor.ts";
import { Editor } from "../../src/photoshop/model/editor.ts";
import { bytes } from "../../src/photoshop/model/types.ts";
import { BLEND_MODES } from "../../src/photoshop/pixels/blend.ts";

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
