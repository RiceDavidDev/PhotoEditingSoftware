import test from "node:test";
import assert from "node:assert/strict";
import { Editor } from "../../src/photoshop/model/editor.ts";
import { bytes } from "../../src/photoshop/model/types.ts";
import type { Bytes } from "../../src/photoshop/model/types.ts";
import { contentFill } from "../../src/photoshop/pixels/contentFill.ts";
import { ellipseSelection, growSelection, rectSelection } from "../../src/photoshop/pixels/selection.ts";

function picture(w: number, h: number, color: (x: number, y: number) => number[]): Bytes {
  const p = bytes(w * h * 4, 255);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) p.set(color(x, y), (y * w + x) * 4);
  return p;
}
const stripes = (x: number) => (Math.floor(x / 6) % 2 ? [220, 200, 60] : [40, 60, 120]);

test("continues a pattern through the hole and leaves the rest alone", () => {
  const w = 120, h = 100, want = picture(w, h, stripes);
  const rgba = new Uint8ClampedArray(want), hole = ellipseSelection(w, h, { x: 40, y: 30, w: 36, h: 36 });
  for (let i = 0; i < hole.length; i++) if (hole[i]) rgba.set([255, 0, 255], i * 4);
  const got = contentFill({ width: w, height: h, rgba, hole });
  let error = 0, n = 0;
  for (let i = 0; i < hole.length; i++) for (let k = 0; k < 3; k++) {
    if (hole[i]) { error += Math.abs(got[i * 4 + k] - want[i * 4 + k]); n++; } else assert.equal(got[i * 4 + k], rgba[i * 4 + k]);
  }
  assert.ok(error / n < 8, `average error ${error / n}`);
});

test("works when the hole touches the picture's edge", () => {
  const w = 80, h = 60, rgba = picture(w, h, () => [90, 140, 200]), hole = rectSelection(w, h, { x: 0, y: 0, w: 25, h: 25 });
  for (let i = 0; i < hole.length; i++) if (hole[i]) rgba.set([0, 0, 0], i * 4);
  const got = contentFill({ width: w, height: h, rgba, hole });
  assert.deepEqual([...got.subarray(0, 3)], [90, 140, 200]);
});

test("says so when there is nothing to copy from", () => {
  assert.throws(() => contentFill({ width: 20, height: 20, rgba: bytes(1600, 255), hole: bytes(400, 1) }), /enough picture/);
});

test("growSelection adds the radius on each side", () => {
  const g = growSelection(rectSelection(40, 40, { x: 15, y: 15, w: 10, h: 10 }), 40, 40, 5);
  assert.equal(g[20 * 40 + 14], 255); // next to the old edge: fully selected
  assert.ok(g[20 * 40 + 10] > 60 && g[20 * 40 + 10] < 200); // the new edge is soft
  assert.equal(g[20 * 40 + 5], 0);
});

function objectOnBlue(): Editor {
  const e = Editor.fromImage({ name: "", width: 200, height: 160, pixels: picture(200, 160, (x, y) => (Math.hypot(x - 90, y - 70) < 15 ? [200, 30, 30] : [90, 140, 200])) });
  e.applySelection(ellipseSelection(200, 160, { x: 74, y: 54, w: 32, h: 32 }), "replace");
  return e;
}
const pixel = (e: Editor, x: number, y: number) => [...e.flatten({ x, y, w: 1, h: 1 })];

test("fills in place as one undo step, also on a layer that was moved", () => {
  const e = objectOnBlue();
  e.moveBy(-10, 5);
  const before = e.flatten(), job = e.prepareFill(12, false);
  e.applyFill(job, contentFill(job.input));
  assert.deepEqual(pixel(e, 80, 75), [90, 140, 200, 255]);
  e.undo();
  assert.deepEqual(e.flatten(), before);
});

test("fills on a new layer without touching the photo", () => {
  const e = objectOnBlue(), photo = e.active!.pixels.slice(), job = e.prepareFill(4, true);
  e.applyFill(job, contentFill(job.input));
  assert.equal(e.state.layers.length, 2);
  assert.deepEqual(e.state.layers[0].pixels, photo);
  assert.deepEqual(pixel(e, 90, 70), [90, 140, 200, 255]);
});

test("explains what is missing", () => {
  const e = objectOnBlue();
  e.addLayer();
  assert.throws(() => e.prepareFill(4, false), /new layer/);
  e.deselect();
  assert.throws(() => e.prepareFill(4, false), /Select the area/);
});
