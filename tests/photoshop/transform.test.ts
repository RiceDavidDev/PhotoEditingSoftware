import test from "node:test";
import assert from "node:assert/strict";
import { Editor } from "../../src/photoshop/model/editor.ts";
import { bytes } from "../../src/photoshop/model/types.ts";
import type { Bytes } from "../../src/photoshop/model/types.ts";
import { apply, contentBounds, inverseQuadMatrix, isUsable, mapQuad, quadMatrix, quadToQuad, rectQuad, resample } from "../../src/photoshop/pixels/transform.ts";
import type { Quad } from "../../src/photoshop/pixels/transform.ts";
import { rectSelection } from "../../src/photoshop/pixels/selection.ts";

const near = (a: number, b: number, eps: number) => assert.ok(Math.abs(a - b) <= eps, `${a} is not near ${b}`);
function image(w: number, h: number, f: (x: number, y: number) => number[]): { name: string; width: number; height: number; pixels: Bytes } {
  const pixels = bytes(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) pixels.set(f(x, y), (y * w + x) * 4);
  return { name: "p", width: w, height: h, pixels };
}
const noisy = (w: number, h: number) => image(w, h, (x, y) => [(x * 37 + y * 11) % 256, (x * 5 + y * 91) % 256, (x * y) % 256, 255]);
const smooth = (w: number, h: number) => image(w, h, (x, y) => [40 + (x / w) * 180, 40 + (y / h) * 180, 100, 255]);
const odd: Quad = [{ x: 10, y: 5 }, { x: 90, y: 20 }, { x: 80, y: 70 }, { x: 5, y: 60 }];

test("corner maths: corners land where asked, and the reverse undoes it", () => {
  const m = quadMatrix(odd, 30, 20), back = inverseQuadMatrix(odd, 30, 20);
  rectQuad({ x: 0, y: 0, w: 30, h: 20 }).forEach((p, i) => { const q = apply(m, p); near(q.x, odd[i].x, 1e-9); near(q.y, odd[i].y, 1e-9); });
  const p = apply(back, apply(m, { x: 7, y: 13 }));
  near(p.x, 7, 1e-9); near(p.y, 13, 1e-9);
  const same = quadToQuad(odd, odd)({ x: 33, y: 40 });
  near(same.x, 33, 1e-9); near(same.y, 40, 1e-9);
});

test("folded and flat shapes are refused", () => {
  assert.ok(isUsable(odd));
  assert.ok(!isUsable([odd[0], odd[2], odd[1], odd[3]]));
  assert.ok(!isUsable(rectQuad({ x: 0, y: 0, w: 50, h: 0 })));
});

test("an unchanged size copies pixels exactly", () => {
  const p = noisy(31, 17), r = { x: 4, y: 9, w: 31, h: 17 };
  assert.deepEqual(resample(p.pixels, 31, 17, 4, rectQuad(r), r), p.pixels);
});

test("shrinking averages, enlarging stays smooth, and edges stay solid", () => {
  const checks = image(400, 400, (x, y) => ((x + y) % 2 ? [255, 255, 255, 255] : [0, 0, 0, 255]));
  for (const size of [200, 100, 37]) {
    const r = { x: 0, y: 0, w: size, h: size }, out = resample(checks.pixels, 400, 400, 4, rectQuad(r), r);
    for (let i = 0; i < out.length; i += 4) { near(out[i], 127, 12); assert.equal(out[i + 3], 255); }
  }
  const r = { x: 0, y: 0, w: 300, h: 300 }, big = resample(smooth(30, 30).pixels, 30, 30, 4, rectQuad(r), r);
  near(big[(150 * 300 + 150) * 4], 130, 4);
  assert.equal(big[3], 255);
});

test("content bounds", () => {
  const p = image(20, 20, (x, y) => (x >= 3 && x < 9 && y >= 5 && y < 6 ? [1, 1, 1, 9] : [0, 0, 0, 0]));
  assert.deepEqual(contentBounds(p.pixels, 20, 20), { x: 3, y: 5, w: 6, h: 1 });
  assert.equal(contentBounds(bytes(1600), 20, 20), null);
});

function withLayer(w = 31, h = 20): Editor {
  const e = Editor.blank(200, 150);
  e.placeImage(noisy(w, h));
  return e;
}

test("quarter turns and flips lose nothing, for odd sizes too", () => {
  const e = withLayer(), start = e.flatten();
  for (let i = 0; i < 2; i++) e.flip("x");
  assert.deepEqual(e.flatten(), start);
  const before = e.active!.pixels;
  e.rotateQuarter(1);
  const l = e.active!;
  assert.deepEqual([l.w, l.h], [20, 31]);
  // The old bottom-left pixel is now at the top left.
  assert.deepEqual([...l.pixels.subarray(0, 4)], [...before.subarray(19 * 31 * 4, 19 * 31 * 4 + 4)]);
});

test("shrinking and enlarging again brings the detail back", () => {
  const e = withLayer(80, 60), start = e.flatten();
  const s = e.beginTransform();
  e.commitTransform(s, rectQuad({ x: 60, y: 45, w: 8, h: 6 }));
  assert.equal(e.active!.w, 8);
  e.commitTransform(e.beginTransform(), s.quad);
  assert.deepEqual(e.flatten(), start);
});

test("painting makes the painted pixels the new original", () => {
  const e = withLayer(80, 60);
  e.commitTransform(e.beginTransform(), rectQuad({ x: 60, y: 45, w: 40, h: 30 }));
  e.fill([255, 0, 0]);
  assert.equal(e.active!.origin, null);
  e.undo();
  assert.ok(e.active!.origin);
});

test("rotating keeps the size and colour, and undo restores everything", () => {
  const e = Editor.blank(200, 200), before = e.flatten();
  e.placeImage(image(60, 60, () => [200, 50, 50, 255]));
  const s = e.beginTransform(), a = Math.PI / 6;
  e.commitTransform(s, mapQuad(s.quad, (p) => ({ x: 100 + (p.x - 100) * Math.cos(a) - (p.y - 100) * Math.sin(a), y: 100 + (p.x - 100) * Math.sin(a) + (p.y - 100) * Math.cos(a) })));
  let area = 0;
  for (let i = 3; i < e.active!.pixels.length; i += 4) area += e.active!.pixels[i] / 255;
  near(area, 3600, 15);
  assert.deepEqual([...e.flatten({ x: 100, y: 100, w: 1, h: 1 })], [200, 50, 50, 255]);
  e.undo(); e.undo();
  assert.deepEqual(e.flatten(), before);
});

test("masks follow the layer", () => {
  const e = withLayer(60, 60);
  e.applySelection(rectSelection(200, 150, { x: 0, y: 0, w: 100, h: 150 }), "replace");
  e.addMask(); // shows the left half
  e.flip("x");
  assert.deepEqual([...e.flatten({ x: 80, y: 75, w: 1, h: 1 })], [255, 255, 255, 255]);
  assert.notDeepEqual([...e.flatten({ x: 120, y: 75, w: 1, h: 1 })], [255, 255, 255, 255]);
});

function three(): Editor {
  const e = Editor.blank(200, 150);
  for (const [x, y] of [[-60, -30], [0, 10], [70, 40]]) { e.placeImage(image(20, 20, () => [x + 100, 0, 0, 255])); e.moveBy(x, y); }
  e.select(e.state.layers[1].id, "pixels", "range");
  return e;
}
const boxes = (e: Editor) => e.state.layers.slice(1).map((l) => e.boundsOf(l)!);

test("several layers move, align, space out and resize together", () => {
  const e = three();
  assert.equal(e.selected.length, 3);
  e.moveBy(5, 5);
  assert.deepEqual(boxes(e).map((b) => b.x), [35, 95, 165]);
  e.distribute("x");
  assert.deepEqual(boxes(e).map((b) => b.x), [35, 100, 165]);
  e.align("top");
  assert.equal(new Set(boxes(e).map((b) => b.y)).size, 1);
  const s = e.beginTransform();
  e.commitTransform(s, mapQuad(s.quad, (p) => ({ x: p.x * 0.5, y: p.y * 0.5 })));
  boxes(e).forEach((b) => { near(b.w, 10, 1); near(b.h, 10, 1); });
});

test("selecting: toggle, range, and delete keeps at least one layer", () => {
  const e = three(), ids = e.state.layers.map((l) => l.id);
  e.select(ids[2], "pixels", "toggle");
  assert.deepEqual(e.selected.map((l) => l.id), [ids[1], ids[3]]);
  e.deleteLayer();
  assert.deepEqual(e.state.layers.map((l) => l.id), [ids[0], ids[2]]);
  e.select(ids[0], "pixels"); e.select(ids[2], "pixels", "toggle");
  e.deleteLayer();
  assert.equal(e.state.layers.length, 2);
});

test("reordering: step by step and by dropping into a gap", () => {
  const e = three(), ids = e.state.layers.map((l) => l.id), order = () => e.state.layers.map((l) => ids.indexOf(l.id)).join("");
  e.select(ids[0]); e.select(ids[1], "pixels", "toggle");
  e.reorder(1); assert.equal(order(), "2013");
  e.reorder(1); assert.equal(order(), "2301");
  e.reorder(1); assert.equal(order(), "2301");
  e.moveLayersTo(0); assert.equal(order(), "0123");
  e.moveLayersTo(3); assert.equal(order(), "2013");
});

test("merging selected layers looks the same as before", () => {
  const e = three(), want = e.flatten();
  e.mergeDown();
  assert.equal(e.state.layers.length, 2);
  assert.deepEqual(e.flatten(), want);
});

test("cut to new layer leaves the picture looking the same", () => {
  const e = Editor.fromImage(noisy(50, 40)), want = e.flatten();
  e.applySelection(rectSelection(50, 40, { x: 10, y: 10, w: 12, h: 9 }), "replace");
  e.layerFromSelection(true);
  assert.deepEqual(e.flatten(), want);
  assert.equal(e.state.layers[0].pixels[(15 * 50 + 15) * 4 + 3], 0);
  e.undo();
  assert.deepEqual(e.flatten(), want);
});

test("a large placed picture is shrunk to fit but keeps its full size inside", () => {
  const e = Editor.blank(100, 100);
  e.placeImage(noisy(400, 200), true);
  assert.deepEqual([e.active!.w, e.active!.h, e.active!.y], [100, 50, 25]);
  e.commitTransform(e.beginTransform(), rectQuad({ x: 0, y: 0, w: 400, h: 200 }));
  assert.deepEqual(e.active!.pixels, noisy(400, 200).pixels);
});
