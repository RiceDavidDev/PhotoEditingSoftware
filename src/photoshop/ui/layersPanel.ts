// The layer list on the right.
import type { Editor } from "../model/editor.ts";
import type { Bytes, Layer } from "../model/types.ts";
import { BLEND_MODES } from "../pixels/blend.ts";
import type { BlendMode } from "../pixels/blend.ts";
import { el, icon, slider } from "./dom.ts";

const EYE = "M2 10c4-6 12-6 16 0-4 6-12 6-16 0zM10 7.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5";
const DRAG_TYPE = "application/x-ps-layer";
/** Ctrl+click adds or removes a layer, Shift+click selects everything in between. */
const how = (e: MouseEvent) => (e.shiftKey ? "range" : e.ctrlKey || e.metaKey ? "toggle" : "only");
const label = (m: string) => m[0].toUpperCase() + m.slice(1).replace(/-/g, " ");

export class LayersPanel {
  readonly root = el("aside", { className: "ps-layers", ariaLabel: "Layers" });
  // Thumbnails are remembered per pixel buffer and redrawn only when it changes.
  private thumbs = new WeakMap<Bytes, HTMLCanvasElement>();
  // Redrawing the panel while its own slider is moving would replace the slider mid-drag.
  private sliding = false;
  private readonly startTransform: () => void;

  constructor(startTransform: () => void) { this.startTransform = startTransform; }

  /** Forget a thumbnail because its pixels were edited. */
  stale(buffer: Bytes): void { this.thumbs.delete(buffer); }

  render(e: Editor): void {
    if (this.sliding) return;
    const a = e.active;
    const scroll = this.root.querySelector(".ps-layer-list")?.scrollTop ?? 0;
    const button = (text: string, title: string, run: () => void, enabled = true) => el("button", { title, onclick: run, disabled: !enabled }, text);
    const blend = el("select", { ariaLabel: "Blend mode", disabled: !a }, ...BLEND_MODES.map((m) => el("option", { value: m }, label(m))));
    if (a) blend.value = a.blend;
    blend.onchange = () => { if (a) { e.setProps(a.id, { blend: blend.value as BlendMode }); e.endGesture(); } };

    const { layers } = e.state, chosen = e.selected, n = chosen.length, many = n > 1;
    // Up and Down stop working once the selected layers are already at that end.
    const atTop = chosen.every((l, i) => l === layers[layers.length - n + i]), atBottom = chosen.every((l, i) => l === layers[i]);
    const list = el("ul", { className: "ps-layer-list" }, ...[...e.state.layers].reverse().map((l) => this.row(e, l)));
    this.dragToReorder(e, list);
    this.root.replaceChildren(
      el("h2", {}, "Layers"),
      el("label", { className: "ps-field" }, el("span", {}, "Blend"), blend),
      slider("Opacity", 0, 100, Math.round((a?.opacity ?? 1) * 100), "%", (v) => {
        this.sliding = true;
        if (a) e.setProps(a.id, { opacity: v / 100 });
        this.sliding = false;
      }, () => e.endGesture()),
      list,
      el("div", { className: "ps-buttons" },
        button("New", "Add an empty layer (Ctrl+Shift+N)", () => e.addLayer()),
        button("Duplicate", "Copy the layer, or just the selected area (Ctrl+J)", () => e.layerFromSelection()),
        button("Delete", "Delete the selected layers", () => e.deleteLayer(), n > 0 && n < layers.length),
        button("Up", "Move up in the list (Ctrl+])", () => e.reorder(1), !atTop),
        button("Down", "Move down in the list (Ctrl+[)", () => e.reorder(-1), !atBottom),
        many
          ? button("Merge", "Merge the selected layers into one (Ctrl+E)", () => e.mergeDown())
          : button("Merge down", "Merge into the layer below (Ctrl+E)", () => e.mergeDown(), !atBottom && !!a?.visible),
        button("Transform", "Resize, rotate or distort (Ctrl+T)", this.startTransform, n > 0),
      ),
      el("h2", {}, "Mask"),
      el("div", { className: "ps-buttons" }, ...(a?.mask ? [
        button(a.maskEnabled ? "Turn off" : "Turn on", "Show the layer with or without its mask", () => { e.setProps(a.id, { maskEnabled: !a.maskEnabled }); e.endGesture(); }),
        button("Invert", "Swap hidden and visible", () => e.invertMask()),
        button("Apply", "Erase the hidden pixels and remove the mask", () => e.removeMask(true)),
        button("Delete", "Remove the mask and show everything", () => e.removeMask(false)),
      ] : [button("Add mask", "Hide parts of this layer without erasing them. Uses the selection if there is one", () => e.addMask(), !!a)])),
      el("p", { className: "ps-hint" }, a?.mask
        ? e.editing === "mask" ? "Painting on the mask: black hides, white shows." : "Click the mask thumbnail to paint on the mask."
        : ""),
    );
    list.scrollTop = scroll;
  }

  private row(e: Editor, l: Layer): HTMLLIElement {
    const active = l.id === e.state.activeId;
    const eye = el("button", { className: "ps-eye", title: l.visible ? "Hide layer" : "Show layer", ariaPressed: String(l.visible) }, icon(EYE));
    eye.onclick = () => { e.setProps(l.id, { visible: !l.visible }); e.endGesture(); };
    const pick = (what: "pixels" | "mask", buffer: Bytes, channels: 1 | 4) => el("button", {
      className: `ps-thumb${active && e.editing === what ? " on" : ""}`,
      title: what === "mask" ? "Edit the mask" : "Edit the layer",
      onclick: (ev: MouseEvent) => e.select(l.id, what, how(ev)),
    }, this.thumb(buffer, l.w, l.h, channels));
    const name = el("button", { className: "ps-name", title: "Double-click to rename" }, l.name);
    const row = el("li", { className: `ps-layer${active ? " active" : e.isSelected(l.id) ? " also" : ""}${l.visible ? "" : " hidden"}` }, eye, pick("pixels", l.pixels, 4), ...(l.mask ? [pick("mask", l.mask, 1)] : []), name);
    name.onclick = (ev) => { if (ev.detail >= 2) this.rename(e, l, name); else if (!active || how(ev) !== "only" || e.selected.length > 1) e.select(l.id, "pixels", how(ev)); };
    return row;
  }

  /** Drag rows to change the order. Dragging a selected row takes all selected layers. */
  private dragToReorder(e: Editor, list: HTMLUListElement): void {
    const rows = [...list.children] as HTMLLIElement[], n = rows.length;
    let gap = -1; // counted from the top of the list
    const mark = () => rows.forEach((r, i) => { r.classList.toggle("drop-above", i === gap); r.classList.toggle("drop-below", i === n - 1 && gap === n); });
    rows.forEach((row, i) => {
      row.draggable = true;
      row.ondragstart = (ev) => {
        const l = e.state.layers[n - 1 - i];
        ev.dataTransfer!.setData(DRAG_TYPE, String(l.id));
        ev.dataTransfer!.effectAllowed = "move";
      };
      row.ondragend = () => { gap = -1; mark(); };
    });
    list.ondragover = (ev) => {
      if (!ev.dataTransfer?.types.includes(DRAG_TYPE)) return; // a file from outside
      ev.preventDefault();
      ev.stopPropagation();
      ev.dataTransfer.dropEffect = "move";
      gap = rows.filter((r) => { const b = r.getBoundingClientRect(); return ev.clientY > b.top + b.height / 2; }).length;
      mark();
    };
    list.ondragleave = (ev) => { if (!(ev.relatedTarget instanceof Node && list.contains(ev.relatedTarget))) { gap = -1; mark(); } };
    list.ondrop = (ev) => {
      const id = Number(ev.dataTransfer?.getData(DRAG_TYPE));
      if (!id || gap < 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      const to = n - gap;
      if (!e.isSelected(id)) e.select(id);
      e.moveLayersTo(to);
    };
  }

  private rename(e: Editor, l: Layer, name: HTMLElement): void {
    const input = el("input", { type: "text", value: l.name, ariaLabel: "Layer name" });
    let done = false;
    const finish = (save: boolean) => {
      if (done) return;
      done = true;
      const text = input.value.trim();
      if (save && text && text !== l.name) { e.setProps(l.id, { name: text }); e.endGesture(); } else this.render(e);
    };
    input.onblur = () => finish(true);
    input.onkeydown = (ev) => { if (ev.key === "Enter") finish(true); else if (ev.key === "Escape") finish(false); };
    name.replaceWith(input);
    input.closest("li")!.draggable = false; // so the text can be selected with the mouse
    input.focus();
    input.select();
  }

  private thumb(buffer: Bytes, w: number, h: number, channels: 1 | 4): HTMLCanvasElement {
    const cached = this.thumbs.get(buffer);
    if (cached) return cached;
    const k = 36 / Math.max(w, h), c = el("canvas", { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) });
    const g = c.getContext("2d")!, img = g.createImageData(c.width, c.height);
    for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
      const from = (Math.floor(((y + 0.5) * h) / c.height) * w + Math.floor(((x + 0.5) * w) / c.width)) * channels, to = (y * c.width + x) * 4;
      for (let i = 0; i < 4; i++) img.data[to + i] = channels === 4 ? buffer[from + i] : i === 3 ? 255 : buffer[from];
    }
    g.putImageData(img, 0, 0);
    this.thumbs.set(buffer, c);
    return c;
  }
}
