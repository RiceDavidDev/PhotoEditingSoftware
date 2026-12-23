import test from "node:test";
import assert from "node:assert/strict";
import { BLEND_MODES, blendPixel } from "../../src/photoshop/pixels/blend.ts";
import { compositeLayers } from "../../src/photoshop/pixels/composite.ts";
import { falloff } from "../../src/photoshop/pixels/brush.ts";
import * as sel from "../../src/photoshop/pixels/selection.ts";
import { bytes } from "../../src/photoshop/model/types.ts";
import type { Layer } from "../../src/photoshop/model/types.ts";

const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} is not near ${b}`);
const sum = (b: ArrayLike<number>) => Array.from(b).reduce((x, y) => x + y, 0);

function layer(w: number, h: number, rgba: number[], extra: Partial<Layer> = {}): Layer {
  const pixels = bytes(w * h * 4);
  for (let i = 0; i < pixels.length; i++) pixels[i] = rgba[i % 4];
  return { id: 1, name: "", visible: true, opacity: 1, blend: "normal", x: 0, y: 0, w, h, pixels, mask: null, maskEnabled: true, origin: null, ...extra };
}

test("known blend results", () => {
  const one = (m: (typeof BLEND_MODES)[number], b: number, s: number) => blendPixel(m, [b, b, b], [s, s, s])[0];
  near(one("multiply", 0.5, 0.5), 0.25);
  near(one("screen", 0.5, 0.5), 0.75);
  near(one("overlay", 0.25, 0.5), 0.25); // 50% grey leaves overlay unchanged
  near(one("soft-light", 0.3, 0.5), 0.3);
  near(one("difference", 0.2, 0.9), 0.7);
  near(one("color-dodge", 0, 1), 0);
  near(one("color-burn", 1, 0), 1);
});

test("every blend mode stays finite and in range", () => {
  const v = [0, 0.001, 0.25, 0.5, 0.75, 1];
  for (const m of BLEND_MODES) for (const a of v) for (const b of v) for (const c of v) for (const d of v) {
    for (const x of blendPixel(m, [a, b, c], [d, a, b])) assert.ok(x >= -1e-6 && x <= 1 + 1e-6, `${m}: ${x}`);
  }
});

test("luminosity keeps the backdrop's colour and takes the layer's brightness", () => {
  const out = blendPixel("luminosity", [0.6, 0.4, 0.4], [0.5, 0.5, 0.5]);
  near(0.3 * out[0] + 0.59 * out[1] + 0.11 * out[2], 0.5);
  near(out[0] - out[1], 0.2);
});

test("opacity, masks and transparency", () => {
  const base = layer(2, 1, [255, 255, 255, 255]);
  const mask = bytes(2); mask[0] = 255;
  const out = compositeLayers([base, layer(2, 1, [0, 0, 0, 255], { opacity: 0.5, mask })], { x: 0, y: 0, w: 2, h: 1 });
  assert.deepEqual([...out], [128, 128, 128, 255, 255, 255, 255, 255]);
  // Multiply over nothing shows the layer itself, not black.
  assert.deepEqual([...compositeLayers([layer(1, 1, [200, 100, 50, 128], { blend: "multiply" })], { x: 0, y: 0, w: 1, h: 1 })], [200, 100, 50, 128]);
});

test("composite works across strips and with offset layers", () => {
  const out = compositeLayers([layer(1, 100, [9, 9, 9, 255], { x: 1, y: 30 })], { x: 0, y: 0, w: 3, h: 150 });
  for (let y = 0; y < 150; y++) for (let x = 0; x < 3; x++) {
    assert.equal(out[(y * 3 + x) * 4 + 3], x === 1 && y >= 30 && y < 130 ? 255 : 0);
  }
});

test("brush falloff", () => {
  assert.equal(falloff(0, 10, 0), 1);
  assert.equal(falloff(9, 10, 1), 1);
  assert.equal(falloff(11, 10, 1), 0);
  assert.ok(falloff(5, 10, 0) < 0.6);
});

test("shape selections cover the right area", () => {
  assert.equal(sum(sel.rectSelection(10, 10, { x: 2, y: 3, w: 4, h: 5 })) / 255, 20);
  near(sum(sel.ellipseSelection(100, 100, { x: 10, y: 10, w: 80, h: 80 })) / 255, Math.PI * 1600, 10);
  near(sum(sel.polygonSelection(50, 50, [{ x: 5, y: 5 }, { x: 45, y: 5 }, { x: 5, y: 45 }])) / 255, 800, 5);
  // Partly off the canvas must not wrap round or crash.
  near(sum(sel.ellipseSelection(20, 20, { x: -20, y: -20, w: 40, h: 40 })) / 255, Math.PI * 100, 3);
});

test("magic wand: contiguous stops at a wall, non-contiguous does not", () => {
  const w = 9, h = 5, img = bytes(w * h * 4, 255);
  for (let y = 0; y < h; y++) img.fill(0, (y * w + 4) * 4, (y * w + 4) * 4 + 3);
  assert.equal(sum(sel.wandSelection(img, w, h, 0, 0, 10, true)) / 255, 20);
  assert.equal(sum(sel.wandSelection(img, w, h, 0, 0, 10, false)) / 255, 40);
  img.fill(255, (2 * w + 4) * 4, (2 * w + 4) * 4 + 3); // open a gap
  assert.equal(sum(sel.wandSelection(img, w, h, 0, 0, 10, true)) / 255, 41);
});

test("magic wand matches a plain flood fill on random noise", () => {
  const w = 40, h = 30;
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let n = 0; n < 20; n++) {
    const img = bytes(w * h * 4, 255);
    for (let i = 0; i < w * h; i++) if (rnd() < 0.4) img[i * 4] = 0;
    const start = Math.floor(rnd() * w * h), want = new Set([start]), queue = [start];
    while (queue.length) {
      const i = queue.pop()!, x = i % w;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (j < 0 || j >= w * h || want.has(j) || img[j * 4] !== img[start * 4]) continue;
        want.add(j); queue.push(j);
      }
    }
    const got = sel.wandSelection(img, w, h, start % w, Math.floor(start / w), 0, true);
    for (let i = 0; i < w * h; i++) assert.equal(got[i] > 0, want.has(i));
  }
});

test("combine, invert, feather, bounds", () => {
  const a = sel.rectSelection(10, 10, { x: 0, y: 0, w: 5, h: 10 }), b = sel.rectSelection(10, 10, { x: 3, y: 0, w: 5, h: 10 });
  assert.equal(sum(sel.combineSelections(a, b, "add")!) / 255, 80);
  assert.equal(sum(sel.combineSelections(a, b, "subtract")!) / 255, 30);
  assert.equal(sum(sel.combineSelections(a, b, "intersect")!) / 255, 20);
  assert.equal(sel.combineSelections(a, a, "subtract"), null);
  assert.equal(sum(sel.invertSelection(a)) / 255, 50);
  assert.deepEqual(sel.selectionBounds(b, 10, 10), { x: 3, y: 0, w: 5, h: 10 });
  const f = sel.featherSelection(sel.rectSelection(60, 60, { x: 0, y: 0, w: 30, h: 60 }), 60, 60, 6);
  assert.equal(f[30 * 60], 255);
  assert.equal(f[30 * 60 + 59], 0);
  near(f[30 * 60 + 29], 127, 20);
});
