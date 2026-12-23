// The picture area: zooming, panning, and turning mouse or pen events into
// image positions for the tools.
import type { Editor } from "../model/editor.ts";
import type { Point } from "../model/types.ts";
import { Compositor } from "../gpu/compositor.ts";
import type { View } from "../gpu/compositor.ts";
import { el, svg } from "./dom.ts";
import { startTool } from "./tools.ts";
import { TransformBox } from "./transformBox.ts";
import type { Drag, Pointer, ToolContext, ToolSettings } from "./tools.ts";

export interface ViewportHooks {
  settings: ToolSettings;
  settingsChanged(): void;
  say(message: string): void;
  viewChanged(zoom: number): void;
  /** The transform frame opened, moved or closed. */
  transformChanged(): void;
}

export class Viewport {
  readonly root: HTMLDivElement;
  readonly compositor: Compositor;
  spaceHeld = false;
  /** Set while layers are being resized or rotated. */
  transform: TransformBox | null = null;
  private readonly canvas = el("canvas", { className: "ps-canvas" });
  private readonly outlinePath = svg("path", { class: "ps-outline" });
  private readonly guidePath = svg("path", { class: "ps-guide" });
  private readonly framePath = svg("path", { class: "ps-frame" });
  private readonly handlePath = svg("path", { class: "ps-handles" });
  private readonly brushRing = el("div", { className: "ps-brush-ring" });
  private readonly hooks: ViewportHooks;
  private editor: Editor;
  private view: View = { zoom: 1, panX: 0, panY: 0 }; // in physical screen pixels
  private frame = 0;
  private needsComposite = true;
  private fitted = false;
  private busy = false;
  private ctrlHeld = false;
  private hover: { x: number; y: number } | null = null;
  private readonly ants: number;
  private readonly resizer: ResizeObserver;

  constructor(editor: Editor, hooks: ViewportHooks) {
    this.editor = editor;
    this.hooks = hooks;
    this.root = el("div", { className: "ps-viewport" }, this.canvas, svg("svg", { class: "ps-overlay" }, this.outlinePath, this.guidePath, this.framePath, this.handlePath), this.brushRing);
    this.compositor = new Compositor(this.canvas, () => this.redraw());
    this.resizer = new ResizeObserver(() => this.resize());
    this.resizer.observe(this.root);
    this.root.addEventListener("pointerdown", (e) => this.pointerDown(e));
    this.root.addEventListener("pointermove", (e) => { this.hover = this.local(e); this.ctrlHeld = e.ctrlKey; this.updateCursor(); });
    this.root.addEventListener("dblclick", () => { if (this.transform && !this.spaceHeld) this.endTransform(true); });
    this.root.addEventListener("pointerleave", () => { this.hover = null; this.updateCursor(); });
    this.root.addEventListener("wheel", (e) => this.wheel(e), { passive: false });
    this.root.addEventListener("contextmenu", (e) => e.preventDefault());
    this.ants = window.setInterval(() => { if (this.editor.state.selection && !document.hidden) this.schedule(); }, 100);
  }

  dispose(): void {
    clearInterval(this.ants);
    cancelAnimationFrame(this.frame);
    this.resizer.disconnect();
    this.compositor.dispose();
    this.root.remove();
  }

  setEditor(editor: Editor): void { this.editor = editor; this.endTransform(false); this.outline(null); this.fit(); }
  get dragging(): boolean { return this.busy; }

  // ---- drawing ------------------------------------------------------------

  /** Layers or view changed. Draws once per screen refresh, however often it is called. */
  redraw(): void { this.needsComposite = true; this.schedule(); }

  private schedule(): void {
    this.frame ||= requestAnimationFrame((ms) => {
      this.frame = 0;
      if (!this.canvas.width || !this.canvas.height) return;
      if (this.needsComposite) { this.needsComposite = false; this.compositor.composite(this.editor.state, this.view, this.transform?.warps()); }
      this.compositor.present(this.editor.state, this.view, ms / 1000);
    });
  }

  private get dpr(): number { return window.devicePixelRatio || 1; }

  /** Matches the canvas to the window. False while the window has no size yet. */
  private measure(): boolean {
    const w = Math.round(this.root.clientWidth * this.dpr), h = Math.round(this.root.clientHeight * this.dpr);
    if (!w || !h) return false;
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    return true;
  }

  private resize(): void {
    if (!this.fitted) this.fit(); else if (this.measure()) this.redraw();
  }

  // ---- resize and rotate ---------------------------------------------------------

  beginTransform(): void {
    if (this.transform) return;
    this.transform = new TransformBox(this.editor, () => this.transformMoved());
    this.transformMoved();
  }

  /** Closes the frame. If applying fails, it stays open so no work is lost. */
  endTransform(apply: boolean): void {
    const t = this.transform;
    if (!t) return;
    if (apply) try { t.apply(); } catch (err) { this.hooks.say(err instanceof Error ? err.message : String(err)); return; }
    this.transform = null;
    this.transformMoved();
  }

  private transformMoved(): void { this.drawFrame(); this.updateCursor(); this.redraw(); this.hooks.transformChanged(); }

  private toScreen = (p: Point): Point => ({ x: (p.x * this.view.zoom + this.view.panX) / this.dpr, y: (p.y * this.view.zoom + this.view.panY) / this.dpr });

  private drawFrame(): void {
    const lines = this.transform?.outline(this.toScreen);
    this.framePath.setAttribute("d", lines?.frame ?? "");
    this.handlePath.setAttribute("d", lines?.handles ?? "");
  }

  private guides(xs: number[], ys: number[]): void {
    const { clientWidth: w, clientHeight: h } = this.root;
    this.guidePath.setAttribute("d", xs.map((x) => `M${this.toScreen({ x, y: 0 }).x} 0V${h}`).join("") + ys.map((y) => `M0 ${this.toScreen({ x: 0, y }).y}H${w}`).join(""));
  }

  /** How close to a handle counts as touching it, in image pixels. */
  private get reach(): number { return (10 * this.dpr) / this.view.zoom; }

  // ---- view -----------------------------------------------------------------

  /** Shows the whole image, never larger than 100%. */
  fit(): void {
    this.fitted = this.measure();
    if (!this.fitted) return; // resize() tries again once the window has a size
    const { width: cw, height: ch } = this.canvas, { width: w, height: h } = this.editor.state, margin = 40 * this.dpr;
    this.setView(Math.min(1, Math.max(0.01, Math.min((cw - margin) / w, (ch - margin) / h))));
  }
  actualSize(): void { this.setView(1); }

  private setView(zoom: number): void {
    const { width: w, height: h } = this.editor.state;
    this.view = { zoom, panX: Math.round((this.canvas.width - w * zoom) / 2), panY: Math.round((this.canvas.height - h * zoom) / 2) };
    this.viewMoved();
  }

  zoomBy(factor: number, at: Point = { x: this.root.clientWidth / 2, y: this.root.clientHeight / 2 }): void {
    const v = this.view, zoom = Math.min(64, Math.max(0.01, v.zoom * factor)), k = zoom / v.zoom;
    const x = at.x * this.dpr, y = at.y * this.dpr;
    // Keep the image point under the cursor where it is.
    this.view = { zoom, panX: Math.round(x - (x - v.panX) * k), panY: Math.round(y - (y - v.panY) * k) };
    this.viewMoved();
  }

  private viewMoved(): void { this.drawFrame(); this.hooks.viewChanged(this.view.zoom); this.updateCursor(); this.redraw(); }

  private wheel(e: WheelEvent): void {
    e.preventDefault();
    if (e.shiftKey) {
      this.view.panX -= (e.deltaX || e.deltaY) * this.dpr;
      this.viewMoved();
    } else this.zoomBy(Math.exp(-e.deltaY * 0.0015), this.local(e));
  }

  // ---- pointer ----------------------------------------------------------------

  private local(e: MouseEvent): Point {
    const b = this.root.getBoundingClientRect();
    return { x: e.clientX - b.left, y: e.clientY - b.top };
  }

  private toImage(e: PointerEvent): Pointer {
    const p = this.local(e), v = this.view;
    return {
      x: (p.x * this.dpr - v.panX) / v.zoom, y: (p.y * this.dpr - v.panY) / v.zoom,
      pressure: e.pointerType === "pen" ? e.pressure : 1, shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey || e.metaKey,
    };
  }

  private pointerDown(e: PointerEvent): void {
    if (this.busy || (e.button !== 0 && e.button !== 1)) return;
    // Clicking the picture should take the keyboard back from sliders and text boxes.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    e.preventDefault();
    const tool = this.hooks.settings.tool;
    let drag: Drag | null;
    if (this.spaceHeld || e.button === 1 || (tool === "hand" && !this.transform)) drag = this.panDrag(e);
    else if (this.transform) drag = this.transform.drag(this.toImage(e), this.reach);
    else if (tool === "zoom") { this.zoomBy(e.altKey ? 0.5 : 2, this.local(e)); return; }
    else {
      const context: ToolContext = {
        editor: this.editor, settings: this.hooks.settings,
        outline: (pts) => this.outline(pts), guides: (xs, ys) => this.guides(xs, ys), pixelSize: this.dpr / this.view.zoom,
        settingsChanged: this.hooks.settingsChanged, say: this.hooks.say,
      };
      drag = startTool(context, this.toImage(e));
    }
    if (!drag) return;
    const active = drag, id = e.pointerId;
    this.busy = true;
    this.root.setPointerCapture(id);
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      // The mouse can report several positions per screen refresh. Using them
      // all keeps fast curves smooth.
      const all = ev.getCoalescedEvents();
      for (const c of all.length ? all : [ev]) active.move(this.toImage(c));
    };
    const end = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      this.root.removeEventListener("pointermove", move);
      this.root.removeEventListener("pointerup", end);
      this.root.removeEventListener("pointercancel", end);
      this.busy = false;
      active.up(this.toImage(ev));
      this.updateCursor();
    };
    this.root.addEventListener("pointermove", move);
    this.root.addEventListener("pointerup", end);
    this.root.addEventListener("pointercancel", end);
  }

  private panDrag(start: PointerEvent): Drag {
    const from = this.local(start), { panX, panY } = this.view, v = this.view;
    const toScreen = (p: Pointer): Point => ({ x: p.x * v.zoom + this.view.panX, y: p.y * v.zoom + this.view.panY });
    return {
      move: (p) => {
        const s = toScreen(p);
        this.view = { ...this.view, panX: Math.round(panX + s.x - from.x * this.dpr), panY: Math.round(panY + s.y - from.y * this.dpr) };
        this.viewMoved();
      },
      up() {},
    };
  }

  // ---- overlay ------------------------------------------------------------------

  private outline(points: Point[] | null): void {
    const at = (p: Point) => { const s = this.toScreen(p); return `${s.x.toFixed(1)} ${s.y.toFixed(1)}`; };
    this.outlinePath.setAttribute("d", points?.length ? `M${points.map(at).join("L")}Z` : "");
  }

  /** A ring shows the real brush size. */
  updateCursor(): void {
    const { tool, size } = this.hooks.settings, ring = this.brushRing;
    const t = this.transform, pan = this.spaceHeld || (tool === "hand" && !t);
    const d = (size * this.view.zoom) / this.dpr;
    const show = !pan && !t && (tool === "brush" || tool === "eraser") && this.hover !== null && d >= 4;
    ring.style.display = show ? "block" : "none";
    if (show) {
      ring.style.width = ring.style.height = `${d}px`;
      ring.style.transform = `translate(${this.hover!.x - d / 2}px, ${this.hover!.y - d / 2}px)`;
    }
    if (t && !pan) {
      if (this.hover && !this.busy) {
        const p = { x: (this.hover.x * this.dpr - this.view.panX) / this.view.zoom, y: (this.hover.y * this.dpr - this.view.panY) / this.view.zoom };
        const c = t.cursorAt(p, this.reach);
        this.root.style.cursor = this.ctrlHeld && c.endsWith("resize") ? "crosshair" : c;
      }
      return;
    }
    this.root.style.cursor = pan ? "grab" : show ? "none" : tool === "move" ? "move" : tool === "zoom" ? "zoom-in" : "crosshair";
  }
}
