// The Editor holds the open document and every command that changes it.
// Buttons and tools call these methods, never the data directly, so every
// change can be undone and is announced to the screen.
import { History, PatchRecorder, snapshot } from "./history.ts";
import type { Patch } from "./history.ts";
import { bytes, intersect, union } from "./types.ts";
import type { Bytes, DocState, ImagePixels, Layer, Rect } from "./types.ts";
import { compositeLayers } from "../pixels/composite.ts";
import { Stroke, fillTarget, paintOver } from "../pixels/brush.ts";
import type { BrushSettings, Paint, SelectionClip, StrokeTarget } from "../pixels/brush.ts";
import { combineSelections, featherSelection, growSelection, invertSelection, selectionBounds } from "../pixels/selection.ts";
import type { CombineMode } from "../pixels/selection.ts";
import type { FillInput } from "../pixels/contentFill.ts";

export type LayerProps = Partial<Pick<Layer, "name" | "visible" | "opacity" | "blend" | "maskEnabled">>;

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
  private nextId = 1;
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

  /** Runs a change and records it as one undo step. */
  private change(label: string, fn: () => Patch[] | void, mergeKey: string | null = null): void {
    if (this.stroke) this.endStroke();
    const before = snapshot(this.state);
    const patches = fn() ?? [];
    this.record(label, before, patches, mergeKey);
  }

  private record(label: string, before: DocState, patches: Patch[], mergeKey: string | null = null): void {
    this.history.push(label, before, snapshot(this.state), patches, mergeKey);
    for (const p of patches) for (const t of p.tiles) this.events.pixels(p.buffer, t);
    this.dirty = true;
    this.fixEditing();
    this.events.changed();
  }

  private fixEditing(): void { if (!this.active?.mask) this.editing = "pixels"; }

  undo(): void { this.step(() => this.history.undo(this.events.pixels)); }
  redo(): void { this.step(() => this.history.redo(this.events.pixels)); }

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
      x: r.x, y: r.y, w: r.w, h: r.h, pixels, mask: null, maskEnabled: true,
    };
  }

  private insertAboveActive(l: Layer): void {
    const i = this.state.layers.findIndex((x) => x.id === this.state.activeId);
    this.state.layers.splice(i < 0 ? this.state.layers.length : i + 1, 0, l);
    this.state.activeId = l.id;
    this.editing = "pixels";
  }

  select(id: number, editing: "pixels" | "mask" = "pixels"): void {
    this.state.activeId = id;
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

  /** Adds a picture as a new layer, centred on the canvas. */
  placeImage(img: ImagePixels): void {
    this.change("Place image", () => {
      const x = Math.round((this.state.width - img.width) / 2), y = Math.round((this.state.height - img.height) / 2);
      this.insertAboveActive(this.makeLayer(img.name, { x, y, w: img.width, h: img.height }, img.pixels));
    });
  }

  duplicateLayer(): void {
    const l = this.active;
    if (!l) return;
    this.change("Duplicate layer", () => this.insertAboveActive({
      ...l, id: this.nextId++, name: `${l.name} copy`,
      pixels: new Uint8ClampedArray(l.pixels), mask: l.mask && new Uint8ClampedArray(l.mask),
    }));
  }

  deleteLayer(): void {
    const i = this.state.layers.findIndex((l) => l.id === this.state.activeId);
    if (i < 0 || this.state.layers.length === 1) return;
    this.change("Delete layer", () => {
      this.state.layers.splice(i, 1);
      this.state.activeId = this.state.layers[Math.max(0, i - 1)].id;
    });
  }

  /** Moves the active layer up (+1) or down (-1) the stack. */
  reorder(by: 1 | -1): void {
    const { layers } = this.state;
    const i = layers.findIndex((l) => l.id === this.state.activeId), j = i + by;
    if (i < 0 || j < 0 || j >= layers.length) return;
    this.change("Reorder layers", () => { [layers[i], layers[j]] = [layers[j], layers[i]]; });
  }

  setProps(id: number, props: LayerProps): void {
    const l = this.state.layers.find((x) => x.id === id);
    if (!l) return;
    this.change("Change layer", () => { Object.assign(l, props); }, `props:${id}:${Object.keys(props).join()}`);
  }

  moveBy(dx: number, dy: number): void {
    const l = this.active;
    if (!l || (!dx && !dy)) return;
    this.change("Move layer", () => { l.x += dx; l.y += dy; }, `move:${l.id}`);
  }

  mergeDown(): void {
    const { layers } = this.state;
    const i = layers.findIndex((l) => l.id === this.state.activeId);
    if (i < 1 || !layers[i].visible) return;
    this.change("Merge down", () => {
      const top = layers[i], under = layers[i - 1];
      const r = union(under, top);
      // Bake both into one picture. The result keeps the lower layer's own
      // opacity and blend mode, so those must not be baked in as well.
      const pixels = compositeLayers([{ ...under, visible: true, opacity: 1, blend: "normal" }, top], r);
      layers.splice(i - 1, 2, { ...under, ...r, pixels, mask: null });
      this.state.activeId = under.id;
    });
  }

  // ---- masks --------------------------------------------------------------

  /** Adds a mask. With a selection, only the selected part stays visible. */
  addMask(): void {
    const l = this.active;
    if (!l || l.mask) return;
    this.change("Add mask", () => {
      this.coverCanvas(l);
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
    });
  }

  invertMask(): void {
    const l = this.active;
    if (!l?.mask) return;
    this.change("Invert mask", () => { l.mask = invertSelection(l.mask!); });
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
    if (dirty.w && dirty.h) this.events.pixels(this.target(l).buffer, dirty);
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
        this.editing = "pixels";
      });
      return;
    }
    const l = this.state.layers.find((x) => x.id === job.layerId);
    if (!l) return;
    this.change("Content-aware fill", () => {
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
    this.change("Clear", () => [fillTarget(this.target(l), { kind: "erase" }, this.clip)]);
  }

  /** Copies the selected part of the active layer to a new layer. */
  layerFromSelection(): void {
    const l = this.active, { selection, width, height } = this.state;
    if (!l) return;
    if (!selection) return this.duplicateLayer();
    const bounds = selectionBounds(selection, width, height);
    const r = bounds && intersect(bounds, l);
    if (!r || !r.w || !r.h) return;
    this.change("Layer from selection", () => {
      const p = bytes(r.w * r.h * 4);
      for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) {
        const from = ((y + r.y - l.y) * l.w + (x + r.x - l.x)) * 4, to = (y * r.w + x) * 4;
        p[to] = l.pixels[from]; p[to + 1] = l.pixels[from + 1]; p[to + 2] = l.pixels[from + 2];
        const shown = l.mask && l.maskEnabled ? l.mask[from / 4] / 255 : 1;
        p[to + 3] = (l.pixels[from + 3] * shown * selection[(y + r.y) * width + x + r.x]) / 255;
      }
      this.insertAboveActive({ ...this.makeLayer(`${l.name} selection`, r, p), blend: l.blend, opacity: l.opacity });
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
