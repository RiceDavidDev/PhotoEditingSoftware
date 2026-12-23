// The Editor holds the open document and every command that changes it.
// Buttons and tools call these methods, never the data directly, so every
// change can be undone and is announced to the screen.
import { History, PatchRecorder, snapshot } from "./history.ts";
import type { Patch } from "./history.ts";
import { bytes, intersect, union } from "./types.ts";
import type { Bytes, DocState, ImagePixels, Layer, Origin, Rect } from "./types.ts";
import { compositeLayers } from "../pixels/composite.ts";
import { Stroke, fillTarget, paintOver } from "../pixels/brush.ts";
import type { BrushSettings, Paint, SelectionClip, StrokeTarget } from "../pixels/brush.ts";
import { combineSelections, featherSelection, growSelection, invertSelection, selectionBounds } from "../pixels/selection.ts";
import type { CombineMode } from "../pixels/selection.ts";
import type { FillInput } from "../pixels/contentFill.ts";
import { contentBounds, isUpright, isUsable, mapQuad, quadBounds, quadCenter, quadToQuad, rectQuad, resample } from "../pixels/transform.ts";
import type { Quad, Resampler } from "../pixels/transform.ts";

export type LayerProps = Partial<Pick<Layer, "name" | "visible" | "opacity" | "blend" | "maskEnabled">>;

export type AlignEdge = "left" | "center" | "right" | "top" | "middle" | "bottom";

/** The layers being transformed, and the frame around them before any change. */
export interface TransformStart { items: { id: number; origin: Origin; quad: Quad }[]; quad: Quad }

/** Everything a content-aware fill needs, and where its result goes. */
export interface FillJob {
  input: FillInput;
  area: Rect; // on the canvas
  strength: Bytes; // how much of the result to use at each pixel, for soft edges
  layerId: number | null; // null = put the result on a new layer
}

export interface EditorEvents {
  /** Part of a buffer changed in place, so the GPU copy needs that part again. */
  pixels(buffer: Bytes, area: Rect): void;
  /** Anything else changed: layers, selection, active layer. */
  changed(): void;
}

export class Editor {
  name = "Untitled";
  state: DocState;
  /** Whether brush, fill and delete act on the layer's picture or its mask. */
  editing: "pixels" | "mask" = "pixels";
  events: EditorEvents = { pixels() {}, changed() {} };
  /** Changes since the last save, used for the "unsaved" warning. */
  dirty = false;
  private history = new History();
  /** Largest layer side allowed. The window sets this to what the graphics card can hold. */
  maxSide = 16384;
  /** Redraws transformed layers. The window swaps in the faster graphics card version. */
  resampler: Resampler = resample;
  private nextId = 1;
  private extra = new Set<number>(); // layers selected besides the active one
  private bounds = new WeakMap<Bytes, Rect | null>();
  private stroke: { stroke: Stroke; before: DocState; label: string } | null = null;

  constructor(width: number, height: number) {
    this.state = { width, height, layers: [], activeId: null, selection: null };
  }

  // ---- opening ----------------------------------------------------------

  static fromImage(img: ImagePixels): Editor {
    const e = new Editor(img.width, img.height);
    e.name = img.name;
    const l = e.makeLayer("Background", { x: 0, y: 0, w: img.width, h: img.height }, img.pixels);
    e.state.layers.push(l);
    e.state.activeId = l.id;
    return e;
  }

  static blank(width: number, height: number): Editor {
    return Editor.fromImage({ name: "Untitled", width, height, pixels: bytes(width * height * 4, 255) });
  }

  static fromState(name: string, state: DocState): Editor {
    const e = new Editor(state.width, state.height);
    e.name = name;
    e.state = state;
    e.nextId = 1 + state.layers.reduce((m, l) => Math.max(m, l.id), 0);
    return e;
  }

  // ---- reading ----------------------------------------------------------

  get active(): Layer | null { return this.state.layers.find((l) => l.id === this.state.activeId) ?? null; }
  /** The active layer and any others selected with it, bottom first. */
  get selected(): Layer[] { return this.state.layers.filter((l) => this.isSelected(l.id)); }
  isSelected(id: number): boolean { return id === this.state.activeId || this.extra.has(id); }
  get canvasRect(): Rect { return { x: 0, y: 0, w: this.state.width, h: this.state.height }; }
  get undoLabel(): string | null { return this.history.undoLabel; }
  get redoLabel(): string | null { return this.history.redoLabel; }
  get isStroking(): boolean { return this.stroke !== null; }

  flatten(area: Rect = this.canvasRect): Bytes { return compositeLayers(this.state.layers, area); }

  private get clip(): SelectionClip | null {
    const { selection: mask, width, height } = this.state;
    return mask ? { mask, width, height } : null;
  }

  // ---- change plumbing ----------------------------------------------------

  private edited = (buffer: Bytes, area: Rect): void => { this.bounds.delete(buffer); this.events.pixels(buffer, area); };

  /** Runs a change and records it as one undo step. */
  private change(label: string, fn: () => Patch[] | void, mergeKey: string | null = null): void {
    if (this.stroke) this.endStroke();
    const before = snapshot(this.state);
    const patches = fn() ?? [];
    this.record(label, before, patches, mergeKey);
  }

  private record(label: string, before: DocState, patches: Patch[], mergeKey: string | null = null): void {
    this.history.push(label, before, snapshot(this.state), patches, mergeKey);
    for (const p of patches) for (const t of p.tiles) this.edited(p.buffer, t);
    this.dirty = true;
    this.fixEditing();
    this.events.changed();
  }

  private fixEditing(): void {
    if (!this.active?.mask) this.editing = "pixels";
    for (const id of this.extra) if (!this.state.layers.some((l) => l.id === id)) this.extra.delete(id);
  }

  undo(): void { this.step(() => this.history.undo(this.edited)); }
  redo(): void { this.step(() => this.history.redo(this.edited)); }

  private step(go: () => DocState | null): void {
    if (this.stroke) this.endStroke();
    const s = go();
    if (!s) return;
    this.state = s;
    this.dirty = true;
    this.fixEditing();
    this.events.changed();
  }

  /** Call when a slider drag ends, so the next drag is its own undo step. */
  endGesture(): void { this.history.seal(); }

  // ---- layers -------------------------------------------------------------

  private makeLayer(name: string, r: Rect, pixels: Bytes): Layer {
    return {
      id: this.nextId++, name, visible: true, opacity: 1, blend: "normal",
      x: r.x, y: r.y, w: r.w, h: r.h, pixels, mask: null, maskEnabled: true, origin: null,
    };
  }

  private insertAboveActive(l: Layer): void {
    const i = this.state.layers.findIndex((x) => x.id === this.state.activeId);
    this.state.layers.splice(i < 0 ? this.state.layers.length : i + 1, 0, l);
    this.state.activeId = l.id;
    this.extra.clear();
    this.editing = "pixels";
  }

  /** "toggle" adds or removes one layer (Ctrl+click), "range" selects up to it (Shift+click). */
  select(id: number, editing: "pixels" | "mask" = "pixels", how: "only" | "toggle" | "range" = "only"): void {
    const { layers, activeId } = this.state;
    if (how === "range" && activeId !== null) {
      const i = layers.findIndex((l) => l.id === activeId), j = layers.findIndex((l) => l.id === id);
      this.extra = new Set(layers.slice(Math.min(i, j), Math.max(i, j) + 1).map((l) => l.id));
    } else if (how === "toggle" && this.isSelected(id)) {
      const rest = this.selected.filter((l) => l.id !== id);
      if (!rest.length) return;
      this.extra = new Set(rest.map((l) => l.id));
      if (id === activeId) this.state.activeId = rest[rest.length - 1].id;
    } else {
      if (how === "toggle") this.extra = new Set(this.selected.map((l) => l.id));
      else this.extra.clear();
      this.state.activeId = id;
    }
    this.editing = editing;
    this.fixEditing();
    this.events.changed();
  }

  addLayer(): void {
    this.change("New layer", () => {
      const r = this.canvasRect;
      this.insertAboveActive(this.makeLayer(`Layer ${this.nextId}`, r, bytes(r.w * r.h * 4)));
    });
  }

  /** Adds a picture as a new layer, centred. With `fit`, a larger one is shrunk to the canvas. */
  placeImage(img: ImagePixels, fit = false): void {
    this.change("Place image", () => {
      const { width, height } = this.state;
      const k = fit ? Math.min(1, width / img.width, height / img.height) : 1;
      const w = Math.max(1, Math.round(img.width * k)), h = Math.max(1, Math.round(img.height * k));
      const r = { x: Math.round((width - w) / 2), y: Math.round((height - h) / 2), w, h };
      const l = this.makeLayer(img.name, { ...r, w: img.width, h: img.height }, img.pixels);
      // The full-size picture is kept, so the layer can be enlarged again without blur.
      if (k < 1) this.redrawLayer(l, { pixels: img.pixels, mask: null, w: img.width, h: img.height, quad: rectQuad(r) }, rectQuad(r));
      this.insertAboveActive(l);
    });
  }

  /** Copies all selected layers. The copies go above the topmost one. */
  duplicateLayer(): void {
    const chosen = this.selected;
    if (!chosen.length) return;
    this.change(chosen.length > 1 ? "Duplicate layers" : "Duplicate layer", () => {
      const copies = chosen.map((l) => ({
        ...l, id: this.nextId++, name: `${l.name} copy`,
        pixels: new Uint8ClampedArray(l.pixels), mask: l.mask && new Uint8ClampedArray(l.mask),
      }));
      this.state.layers.splice(this.state.layers.indexOf(chosen[chosen.length - 1]) + 1, 0, ...copies);
      this.state.activeId = copies[copies.length - 1].id;
      this.extra = new Set(copies.map((l) => l.id));
    });
  }

  deleteLayer(): void {
    const chosen = this.selected, { layers } = this.state;
    if (!chosen.length || chosen.length === layers.length) return;
    this.change(chosen.length > 1 ? "Delete layers" : "Delete layer", () => {
      const i = layers.indexOf(chosen[0]);
      this.state.layers = layers.filter((l) => !chosen.includes(l));
      this.state.activeId = this.state.layers[Math.max(0, i - 1)].id;
    });
  }

  /** Moves the selected layers up (+1) or down (-1) the stack. */
  reorder(by: 1 | -1): void {
    const next = [...this.state.layers], n = next.length;
    for (let k = 1; k < n; k++) {
      const i = by === 1 ? n - 1 - k : k; // start at the end they move towards
      if (this.isSelected(next[i].id) && !this.isSelected(next[i + by].id)) [next[i], next[i + by]] = [next[i + by], next[i]];
    }
    this.setOrder(next);
  }

  /** Moves the selected layers to a gap in the stack. 0 is the bottom. */
  moveLayersTo(gap: number): void {
    const { layers } = this.state, chosen = this.selected;
    const below = layers.slice(0, gap).filter((l) => !chosen.includes(l)), above = layers.slice(gap).filter((l) => !chosen.includes(l));
    this.setOrder([...below, ...chosen, ...above]);
  }

  private setOrder(next: Layer[]): void {
    if (next.some((l, i) => l !== this.state.layers[i])) this.change("Reorder layers", () => { this.state.layers = next; });
  }

  setProps(id: number, props: LayerProps): void {
    const l = this.state.layers.find((x) => x.id === id);
    if (!l) return;
    this.change("Change layer", () => { Object.assign(l, props); }, `props:${id}:${Object.keys(props).join()}`);
  }

  /** Moves all selected layers. */
  moveBy(dx: number, dy: number): void {
    const chosen = this.selected;
    if (!chosen.length || (!dx && !dy)) return;
    this.change("Move layer", () => { for (const l of chosen) { l.x += dx; l.y += dy; } }, `move:${chosen.map((l) => l.id).join()}`);
  }

  /** Merges the selected layers, or the active layer into the one below it. */
  mergeDown(): void {
    const { layers } = this.state, chosen = this.selected;
    if (chosen.length > 1) {
      const top = chosen[chosen.length - 1];
      this.change("Merge layers", () => {
        const r = chosen.reduce<Rect>((all, l) => union(all, l), { x: 0, y: 0, w: 0, h: 0 });
        const merged: Layer = { ...top, x: r.x, y: r.y, w: r.w, h: r.h, visible: true, opacity: 1, blend: "normal", pixels: compositeLayers(chosen, r), mask: null, origin: null };
        this.state.layers = layers.flatMap((l) => (l === top ? [merged] : chosen.includes(l) ? [] : [l]));
        this.state.activeId = merged.id;
        this.extra.clear();
      });
      return;
    }
    const i = layers.findIndex((l) => l.id === this.state.activeId);
    if (i < 1 || !layers[i].visible) return;
    this.change("Merge down", () => {
      const top = layers[i], under = layers[i - 1];
      const r = union(under, top);
      // Bake both into one picture. The result keeps the lower layer's own
      // opacity and blend mode, so those must not be baked in as well.
      const pixels = compositeLayers([{ ...under, visible: true, opacity: 1, blend: "normal" }, top], r);
      layers.splice(i - 1, 2, { ...under, x: r.x, y: r.y, w: r.w, h: r.h, pixels, mask: null, origin: null });
      this.state.activeId = under.id;
    });
  }

  // ---- arranging ------------------------------------------------------------

  /** The canvas area where a layer has something to see. Null if it is empty. */
  boundsOf(l: Layer): Rect | null {
    let b = this.bounds.get(l.pixels);
    if (b === undefined) this.bounds.set(l.pixels, (b = contentBounds(l.pixels, l.w, l.h)));
    return b && { ...b, x: b.x + l.x, y: b.y + l.y };
  }

  /** Topmost visible layer with something under this point. */
  layerAt(x: number, y: number): Layer | null {
    x = Math.floor(x); y = Math.floor(y);
    return this.state.layers.findLast((l) => {
      if (!l.visible || x < l.x || y < l.y || x >= l.x + l.w || y >= l.y + l.h) return false;
      const i = (y - l.y) * l.w + x - l.x;
      return l.pixels[i * 4 + 3] > 20 && (!l.mask || !l.maskEnabled || l.mask[i] > 20);
    }) ?? null;
  }

  private arranged(): { layer: Layer; box: Rect }[] {
    return this.selected.flatMap((layer) => { const box = this.boundsOf(layer); return box ? [{ layer, box }] : []; });
  }

  /** Lines layers up with each other, or a single layer with the canvas. */
  align(edge: AlignEdge): void {
    const items = this.arranged();
    if (!items.length) return;
    const to = items.length === 1 ? this.canvasRect : items.map((i) => i.box).reduce(union);
    this.change("Align layers", () => {
      for (const { layer, box } of items) {
        if (edge === "left") layer.x += to.x - box.x;
        else if (edge === "right") layer.x += to.x + to.w - box.x - box.w;
        else if (edge === "center") layer.x += Math.round(to.x + to.w / 2 - box.x - box.w / 2);
        else if (edge === "top") layer.y += to.y - box.y;
        else if (edge === "bottom") layer.y += to.y + to.h - box.y - box.h;
        else layer.y += Math.round(to.y + to.h / 2 - box.y - box.h / 2);
      }
    });
  }

  /** Spaces three or more layers evenly between the two outermost. */
  distribute(axis: "x" | "y"): void {
    const middle = (b: Rect) => (axis === "x" ? b.x + b.w / 2 : b.y + b.h / 2);
    const items = this.arranged().sort((p, q) => middle(p.box) - middle(q.box));
    if (items.length < 3) return;
    const first = middle(items[0].box), step = (middle(items[items.length - 1].box) - first) / (items.length - 1);
    this.change("Space out layers", () => { items.forEach(({ layer, box }, i) => { layer[axis] += Math.round(first + step * i - middle(box)); }); });
  }

  // ---- resize, rotate, distort ------------------------------------------------

  /** Gathers what a transform needs. Changes nothing yet. */
  beginTransform(): TransformStart {
    const items = this.selected.flatMap((l) => {
      if (!l.visible) return [];
      if (l.origin) return [{ id: l.id, origin: l.origin, quad: mapQuad(l.origin.quad, (p) => ({ x: p.x + l.x, y: p.y + l.y })) }];
      const b = this.boundsOf(l);
      if (!b) return [];
      const r = { ...b, x: b.x - l.x, y: b.y - l.y };
      const origin: Origin = { pixels: crop(l.pixels, l.w, l.h, 4, r), mask: l.mask && crop(l.mask, l.w, l.h, 1, r), w: r.w, h: r.h, quad: rectQuad(r) };
      return [{ id: l.id, origin, quad: rectQuad(b) }];
    });
    if (!items.length) throw new Error("There is nothing to transform. Pick a visible layer that isn't empty.");
    // One layer keeps its own tilted frame. Several share an upright box.
    const quad = items.length === 1 ? items[0].quad : rectQuad(items.map((i) => quadBounds(i.quad)).reduce(union));
    return { items, quad };
  }

  /** Where each layer's corners go when the frame moves to `quad`. */
  static transformed(start: TransformStart, quad: Quad): Quad[] {
    if (start.items.length === 1) return [quad];
    const move = quadToQuad(start.quad, quad);
    return start.items.map((i) => mapQuad(i.quad, move));
  }

  commitTransform(start: TransformStart, quad: Quad, label = "Transform"): void {
    if (quad.every((p, i) => p.x === start.quad[i].x && p.y === start.quad[i].y)) return;
    const quads = Editor.transformed(start, quad);
    for (const q of quads) this.checkQuad(q);
    this.change(label, () => {
      start.items.forEach((item, i) => {
        const l = this.state.layers.find((x) => x.id === item.id);
        if (l) this.redrawLayer(l, item.origin, quads[i]);
      });
    });
  }

  private checkQuad(q: Quad): void {
    if (!isUsable(q)) throw new Error("That shape is too thin or folded over.");
    const { w, h } = quadBounds(q);
    if (w > this.maxSide || h > this.maxSide || w * h > 200_000_000) throw new Error(`That would make a layer of ${w} x ${h} pixels, which is too large.`);
  }

  private redrawLayer(l: Layer, from: Origin, q: Quad): void {
    const r = quadBounds(q);
    l.pixels = this.resampler(from.pixels, from.w, from.h, 4, q, r);
    l.mask = from.mask && this.resampler(from.mask, from.w, from.h, 1, q, r);
    l.x = r.x; l.y = r.y; l.w = r.w; l.h = r.h;
    l.origin = { ...from, quad: mapQuad(q, (p) => ({ x: p.x - r.x, y: p.y - r.y })) };
  }

  flip(axis: "x" | "y"): void {
    const start = this.beginTransform(), b = quadBounds(start.quad);
    this.commitTransform(start, mapQuad(start.quad, (p) => (axis === "x" ? { x: 2 * b.x + b.w - p.x, y: p.y } : { x: p.x, y: 2 * b.y + b.h - p.y })), "Flip");
  }

  /** A quarter turn clockwise (1) or anticlockwise (-1). */
  rotateQuarter(by: 1 | -1): void {
    const start = this.beginTransform(), c = quadCenter(start.quad);
    const turned = mapQuad(start.quad, (p) => ({ x: c.x - by * (p.y - c.y), y: c.y + by * (p.x - c.x) }));
    // An odd size can leave the corners on half pixels, which would blur the layer.
    const x = Math.min(...turned.map((p) => p.x)), y = Math.min(...turned.map((p) => p.y));
    const dx = isUpright(turned) ? Math.round(x) - x : 0, dy = isUpright(turned) ? Math.round(y) - y : 0;
    this.commitTransform(start, mapQuad(turned, (p) => ({ x: p.x + dx, y: p.y + dy })), "Rotate");
  }

  // ---- masks --------------------------------------------------------------

  /** Adds a mask. With a selection, only the selected part stays visible. */
  addMask(): void {
    const l = this.active;
    if (!l || l.mask) return;
    this.change("Add mask", () => {
      this.coverCanvas(l);
      l.origin = null;
      l.mask = bytes(l.w * l.h, 255);
      l.maskEnabled = true;
      const { selection, width } = this.state;
      if (selection) {
        for (let y = 0; y < l.h; y++) for (let x = 0; x < l.w; x++) {
          const cx = x + l.x, cy = y + l.y;
          const inside = cx >= 0 && cy >= 0 && cx < width && cy < this.state.height;
          l.mask[y * l.w + x] = inside ? selection[cy * width + cx] : 0;
        }
        this.state.selection = null;
      }
    });
    this.select(l.id, "mask");
  }

  /** Removes the mask. With `apply`, hidden pixels are really erased first. */
  removeMask(apply: boolean): void {
    const l = this.active;
    if (!l?.mask) return;
    this.change(apply ? "Apply mask" : "Delete mask", () => {
      if (apply) {
        const p = new Uint8ClampedArray(l.pixels);
        for (let i = 0; i < l.mask!.length; i++) p[i * 4 + 3] = (p[i * 4 + 3] * l.mask![i]) / 255;
        l.pixels = p;
      }
      l.mask = null;
      l.origin = null;
    });
  }

  invertMask(): void {
    const l = this.active;
    if (!l?.mask) return;
    this.change("Invert mask", () => { l.mask = invertSelection(l.mask!); l.origin = null; });
  }

  // ---- painting -----------------------------------------------------------

  /** Grows a small layer so paint can land anywhere on the canvas. */
  private coverCanvas(l: Layer): void {
    const r = union(l, this.canvasRect);
    if (r.w === l.w && r.h === l.h) return;
    const pixels = bytes(r.w * r.h * 4), mask = l.mask && bytes(r.w * r.h, 255);
    for (let y = 0; y < l.h; y++) {
      const to = (y + l.y - r.y) * r.w + (l.x - r.x);
      pixels.set(l.pixels.subarray(y * l.w * 4, (y + 1) * l.w * 4), to * 4);
      if (mask) mask.set(l.mask!.subarray(y * l.w, (y + 1) * l.w), to);
    }
    Object.assign(l, r, { pixels, mask });
  }

  private target(l: Layer): StrokeTarget {
    const onMask = this.editing === "mask" && l.mask;
    return { buffer: onMask ? l.mask! : l.pixels, channels: onMask ? 1 : 4, width: l.w, height: l.h, x: l.x, y: l.y };
  }

  /** Masks hold grey, so a colour is turned into its brightness. */
  private paintFor(color: readonly [number, number, number]): Paint {
    if (this.editing !== "mask") return { kind: "color", color };
    const grey = Math.round(0.3 * color[0] + 0.59 * color[1] + 0.11 * color[2]);
    return { kind: "color", color: [grey, grey, grey] };
  }

  /** Starts a stroke. False if the active layer can't be painted on. */
  beginStroke(brush: BrushSettings, color: readonly [number, number, number] | "erase"): boolean {
    const l = this.active;
    if (!l || !l.visible) return false;
    if (this.stroke) this.endStroke();
    const before = snapshot(this.state);
    this.coverCanvas(l);
    l.origin = null;
    const erase = color === "erase";
    this.stroke = {
      stroke: new Stroke(this.target(l), brush, erase ? { kind: "erase" } : this.paintFor(color), this.clip),
      before, label: erase ? "Eraser" : "Brush",
    };
    return true;
  }

  strokeTo(x: number, y: number, pressure: number): void {
    const l = this.active;
    if (!this.stroke || !l) return;
    const dirty = this.stroke.stroke.lineTo(x, y, pressure);
    if (dirty.w && dirty.h) this.edited(this.target(l).buffer, dirty);
  }

  endStroke(): void {
    const s = this.stroke;
    if (!s) return;
    this.stroke = null;
    this.record(s.label, s.before, [s.stroke.finish()]);
  }

  fill(color: readonly [number, number, number], area: Bytes | null = this.state.selection): void {
    const l = this.active;
    if (!l) return;
    this.change("Fill", () => {
      this.coverCanvas(l);
      l.origin = null;
      const clip = area && { mask: area, width: this.state.width, height: this.state.height };
      return [fillTarget(this.target(l), this.paintFor(color), clip)];
    });
  }

  /**
   * Gathers the selected area and the picture around it. The slow work happens
   * elsewhere (pixels/contentFill.ts), then applyFill puts the result in.
   */
  prepareFill(grow: number, onNewLayer: boolean): FillJob {
    const l = this.active, { selection, width, height } = this.state;
    if (!selection) throw new Error("Select the area to fill first, for example with the lasso.");
    if (!onNewLayer && !l?.visible) throw new Error("Pick a visible layer to fill.");
    const limits = onNewLayer ? this.canvasRect : intersect(this.canvasRect, l!);
    const b = selectionBounds(selection, width, height);
    // Look around the hole for about its own size. Far away is rarely a better match.
    const around = b ? Math.min(800, Math.max(96, b.w, b.h)) + grow : 0;
    const area = b && intersect(limits, { x: b.x - around, y: b.y - around, w: b.w + 2 * around, h: b.h + 2 * around });
    const inside = b && intersect(limits, b);
    if (!area || !inside?.w || !inside.h) throw new Error("The selection is outside this layer.");

    const { w, h } = area, chosen = bytes(w * h), picture = onNewLayer ? this.flatten(area) : bytes(w * h * 4);
    for (let y = 0; y < h; y++) {
      const from = (y + area.y) * width + area.x;
      chosen.set(selection.subarray(from, from + w), y * w);
      if (!onNewLayer) {
        const p = ((y + area.y - l!.y) * l!.w + area.x - l!.x) * 4;
        picture.set(l!.pixels.subarray(p, p + w * 4), y * w * 4);
      }
    }
    const strength = growSelection(chosen, w, h, grow);
    if (!onNewLayer && !strength.some((s, i) => s === 0 && picture[i * 4 + 3] === 255)) {
      throw new Error("This layer is empty around the selection. Turn on \"Fill on a new layer\" to use every layer.");
    }
    return { input: { width: w, height: h, rgba: picture, hole: strength }, area, strength, layerId: onNewLayer ? null : l!.id };
  }

  applyFill(job: FillJob, filled: Bytes): void {
    const { area, strength } = job;
    if (job.layerId === null) {
      this.change("Content-aware fill", () => {
        const r = selectionBounds(strength, area.w, area.h)!, p = bytes(r.w * r.h * 4);
        for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) {
          const from = (y + r.y) * area.w + x + r.x, to = (y * r.w + x) * 4;
          p.set(filled.subarray(from * 4, from * 4 + 3), to);
          p[to + 3] = strength[from];
        }
        // It was made from all the layers together, so it belongs on top of them.
        const layer = this.makeLayer("Fill", { x: area.x + r.x, y: area.y + r.y, w: r.w, h: r.h }, p);
        this.state.layers.push(layer);
        this.state.activeId = layer.id;
        this.extra.clear();
        this.editing = "pixels";
      });
      return;
    }
    const l = this.state.layers.find((x) => x.id === job.layerId);
    if (!l) return;
    this.change("Content-aware fill", () => {
      l.origin = null;
      const rec = new PatchRecorder(l.pixels, l.w, l.h, 4), dx = area.x - l.x, dy = area.y - l.y;
      const r = selectionBounds(strength, area.w, area.h)!;
      rec.touch({ x: r.x + dx, y: r.y + dy, w: r.w, h: r.h });
      for (let i = 0; i < strength.length; i++) {
        if (!strength[i]) continue;
        const x = i % area.w, o = (((i - x) / area.w + dy) * l.w + x + dx) * 4;
        paintOver(l.pixels, o, job.input.rgba, i * 4, [filled[i * 4], filled[i * 4 + 1], filled[i * 4 + 2]], strength[i] / 255);
      }
      return [rec.finish()];
    });
  }

  clearSelected(): void {
    const l = this.active;
    if (!l) return;
    this.change("Clear", () => {
      l.origin = null;
      return [fillTarget(this.target(l), { kind: "erase" }, this.clip)];
    });
  }

  /** Copies the selected part of the active layer to a new layer. With `cut`, also removes it here. */
  layerFromSelection(cut = false): void {
    const l = this.active, { selection, width, height } = this.state;
    if (!l) return;
    if (!selection || this.selected.length > 1) {
      if (!cut) this.duplicateLayer();
      return;
    }
    const bounds = selectionBounds(selection, width, height);
    const r = bounds && intersect(bounds, l);
    if (!r || !r.w || !r.h) return;
    this.change(cut ? "Cut to new layer" : "Layer from selection", () => {
      const p = bytes(r.w * r.h * 4);
      for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) {
        const from = ((y + r.y - l.y) * l.w + (x + r.x - l.x)) * 4, to = (y * r.w + x) * 4;
        p[to] = l.pixels[from]; p[to + 1] = l.pixels[from + 1]; p[to + 2] = l.pixels[from + 2];
        const shown = l.mask && l.maskEnabled ? l.mask[from / 4] / 255 : 1;
        p[to + 3] = (l.pixels[from + 3] * shown * selection[(y + r.y) * width + x + r.x]) / 255;
      }
      this.insertAboveActive({ ...this.makeLayer(`${l.name} selection`, r, p), blend: l.blend, opacity: l.opacity });
      if (!cut) return [];
      l.origin = null;
      return [fillTarget({ buffer: l.pixels, channels: 4, width: l.w, height: l.h, x: l.x, y: l.y }, { kind: "erase" }, this.clip)];
    });
  }

  // ---- selection ------------------------------------------------------------

  applySelection(mask: Bytes, mode: CombineMode): void {
    this.change("Select", () => { this.state.selection = combineSelections(this.state.selection, mask, mode); });
  }
  selectAll(): void {
    this.change("Select all", () => { this.state.selection = bytes(this.state.width * this.state.height, 255); });
  }
  deselect(): void {
    if (this.state.selection) this.change("Deselect", () => { this.state.selection = null; });
  }
  invertSelected(): void {
    const s = this.state.selection;
    if (s) this.change("Invert selection", () => { this.state.selection = combineSelections(null, invertSelection(s), "replace"); });
  }
  feather(radius: number): void {
    const s = this.state.selection;
    if (s && radius > 0) this.change("Feather", () => {
      this.state.selection = featherSelection(s, this.state.width, this.state.height, radius);
    });
  }
}

/** A copy of part of a buffer. The whole of it is returned as it is, without copying. */
function crop(src: Bytes, w: number, h: number, channels: number, r: Rect): Bytes {
  if (r.w === w && r.h === h) return src;
  const out = bytes(r.w * r.h * channels);
  for (let y = 0; y < r.h; y++) {
    const from = ((y + r.y) * w + r.x) * channels;
    out.set(src.subarray(from, from + r.w * channels), y * r.w * channels);
  }
  return out;
}
