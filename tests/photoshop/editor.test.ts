import test from "node:test";
import assert from "node:assert/strict";
import { Editor } from "../../src/photoshop/model/editor.ts";
import { loadLayers, saveLayers } from "../../src/photoshop/model/file.ts";
import { rectSelection } from "../../src/photoshop/pixels/selection.ts";
import { bytes } from "../../src/photoshop/model/types.ts";

const brush = { size: 20, hardness: 1, opacity: 1, flow: 1, pressureSize: false };
const at = (e: Editor, x: number, y: number) => [...e.flatten({ x, y, w: 1, h: 1 })];
const small = (n: number) => ({ name: "p", width: n, height: n, pixels: bytes(n * n * 4, 255) });

test("a stroke paints, undoes and redoes exactly", () => {
  const e = Editor.blank(600, 400);
  const before = e.flatten();
  e.beginStroke(brush, [255, 0, 0]);
  e.strokeTo(100, 100, 1); e.strokeTo(500, 300, 1);
  e.endStroke();
  const after = e.flatten();
  assert.deepEqual(at(e, 300, 200), [255, 0, 0, 255]);
  assert.deepEqual(at(e, 300, 100), [255, 255, 255, 255]);
  e.undo(); assert.deepEqual(e.flatten(), before);
  e.redo(); assert.deepEqual(e.flatten(), after);
});

test("stroke opacity is a ceiling, however often the brush passes over", () => {
  const e = Editor.blank(100, 100);
  e.beginStroke({ ...brush, opacity: 0.5 }, [0, 0, 0]);
  for (let i = 0; i < 20; i++) e.strokeTo(i % 2 ? 80 : 20, 50, 1);
  e.endStroke();
  assert.deepEqual(at(e, 50, 50), [128, 128, 128, 255]);
});

test("the selection limits painting, filling and clearing", () => {
  const e = Editor.blank(100, 100);
  e.applySelection(rectSelection(100, 100, { x: 0, y: 0, w: 50, h: 100 }), "replace");
  e.beginStroke(brush, [0, 0, 0]); e.strokeTo(50, 50, 1); e.endStroke();
  assert.equal(at(e, 48, 50)[0], 0);
  assert.equal(at(e, 51, 50)[0], 255);
  e.clearSelected();
  assert.equal(at(e, 10, 10)[3], 0);
  assert.equal(at(e, 60, 10)[3], 255);
});

test("painting on a mask hides pixels without changing them", () => {
  const e = Editor.blank(100, 100);
  e.addMask();
  const pixels = e.active!.pixels.slice();
  e.beginStroke(brush, [0, 0, 0]); e.strokeTo(50, 50, 1); e.endStroke();
  assert.equal(at(e, 50, 50)[3], 0);
  assert.deepEqual(e.active!.pixels, pixels);
  const flat = e.flatten();
  e.removeMask(true);
  assert.deepEqual(e.flatten(), flat);
  e.undo(); e.undo(); e.undo();
  assert.equal(e.active!.mask, null);
  assert.equal(at(e, 50, 50)[3], 255);
});

test("a small placed layer grows when painted, and undo restores its size", () => {
  const e = Editor.blank(100, 100);
  e.placeImage(small(10));
  e.beginStroke(brush, [0, 0, 255]); e.strokeTo(5, 5, 1); e.endStroke();
  assert.equal(e.active!.w, 100);
  assert.deepEqual(at(e, 5, 5), [0, 0, 255, 255]);
  e.undo();
  assert.equal(e.active!.w, 10);
  assert.deepEqual(at(e, 5, 5), [255, 255, 255, 255]);
});

test("moving a layer off the canvas and back loses nothing", () => {
  const e = Editor.blank(50, 50), start = e.flatten();
  e.moveBy(-500, 0); e.endGesture(); e.moveBy(500, 0);
  assert.deepEqual(e.flatten(), start);
});

test("merge down looks the same as the separate layers", () => {
  const e = Editor.fromImage({ name: "a", width: 40, height: 40, pixels: bytes(6400, 200) });
  e.fill([200, 120, 40]);
  e.placeImage(small(20));
  e.fill([90, 160, 220], rectSelection(40, 40, { x: 10, y: 10, w: 20, h: 20 }));
  e.setProps(e.active!.id, { blend: "multiply", opacity: 0.6 });
  const want = e.flatten();
  e.mergeDown();
  assert.equal(e.state.layers.length, 1);
  const got = e.flatten();
  for (let i = 0; i < want.length; i++) assert.ok(Math.abs(want[i] - got[i]) <= 1);
});

test("dragging a slider is one undo step, the next drag is another", () => {
  const e = Editor.blank(4, 4), id = e.active!.id;
  for (const o of [0.9, 0.7, 0.5]) e.setProps(id, { opacity: o });
  e.endGesture();
  e.setProps(id, { opacity: 0.2 });
  e.undo(); assert.equal(e.active!.opacity, 0.5);
  e.undo(); assert.equal(e.active!.opacity, 1);
});

test("layer from selection copies only the selected part", () => {
  const e = Editor.blank(50, 50);
  e.applySelection(rectSelection(50, 50, { x: 10, y: 20, w: 5, h: 6 }), "replace");
  e.layerFromSelection();
  const { x, y, w, h } = e.active!;
  assert.deepEqual({ x, y, w, h }, { x: 10, y: 20, w: 5, h: 6 });
});

test("random edits undo all the way back and redo all the way forward", () => {
  const e = Editor.blank(300, 300), start = e.flatten();
  let seed = 3, steps = 0;
  const rnd = (n: number) => (seed = (seed * 16807) % 2147483647) % n;
  for (let i = 0; i < 80; i++) {
    const n = rnd(9);
    if (n === 0) e.addLayer();
    else if (n === 1) e.placeImage(small(50));
    else if (n === 2) e.addMask();
    else if (n === 3) e.applySelection(rectSelection(300, 300, { x: rnd(200), y: rnd(200), w: 90, h: 90 }), "replace");
    else if (n === 4) e.moveBy(rnd(60) - 30, rnd(60) - 30);
    else if (n === 5) e.mergeDown();
    else if (n === 6) e.deselect();
    else { e.beginStroke(brush, n === 7 ? "erase" : [rnd(256), 0, 0]); e.strokeTo(rnd(300), rnd(300), 1); e.strokeTo(rnd(300), rnd(300), 1); e.endStroke(); }
    e.endGesture();
    steps++;
  }
  const end = e.flatten();
  while (e.undoLabel) e.undo();
  assert.deepEqual(e.flatten(), start);
  while (e.redoLabel) e.redo();
  assert.deepEqual(e.flatten(), end);
  assert.equal(steps, 80);
});

test("a .layers file round-trips, and damaged ones are refused", async () => {
  const e = Editor.blank(30, 20);
  e.placeImage(small(8)); e.addMask();
  e.setProps(e.active!.id, { blend: "overlay", opacity: 0.4, name: "Überlay" });
  const blob = await saveLayers(e.state);
  const s = await loadLayers(blob);
  assert.deepEqual(s.layers, e.state.layers);
  assert.deepEqual(Editor.fromState("x", s).flatten(), e.flatten());
  await assert.rejects(loadLayers(new Blob(["nonsense file"])), /not a .layers/);
  await assert.rejects(loadLayers(blob.slice(0, blob.size - 20)), /damaged/);
});
