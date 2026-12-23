// What the mouse or pen does for each tool. A tool gets positions in image
// pixels and calls the Editor. It knows nothing about zoom or the GPU.
import type { Editor } from "../model/editor.ts";
import { union } from "../model/types.ts";
import type { Point, Rect } from "../model/types.ts";
import { ellipseSelection, featherSelection, polygonSelection, rectSelection, wandSelection } from "../pixels/selection.ts";
import type { CombineMode } from "../pixels/selection.ts";

export type ToolId = "move" | "rect" | "ellipse" | "lasso" | "wand" | "brush" | "eraser" | "bucket" | "eyedropper" | "hand" | "zoom";
export type Rgb = [number, number, number];

export const TOOLS: { id: ToolId; name: string; key: string; icon: string }[] = [
  { id: "move", name: "Move", key: "v", icon: "M10 2v16M2 10h16M10 2l-2.5 2.5M10 2l2.5 2.5M10 18l-2.5-2.5M10 18l2.5-2.5M2 10l2.5-2.5M2 10l2.5 2.5M18 10l-2.5-2.5M18 10l-2.5 2.5" },
  { id: "rect", name: "Rectangle select", key: "m", icon: "M3 7V4h3M9 4h3M14 4h3v3M17 9v3M17 14v2h-3M12 16H9M6 16H3v-3M3 11V9" },
  { id: "ellipse", name: "Ellipse select", key: "o", icon: "M8 3.3a7 7 0 0 1 4 0M14.7 5a7 7 0 0 1 2 3.300M16.700 11.700a7 7 0 0 1-2 3.300M12 16.700a7 7 0 0 1-4 0M5.300 15a7 7 0 0 1-2-3.300M3.300 8.300a7 7 0 0 1 2-3.300" },
  { id: "lasso", name: "Lasso select", key: "l", icon: "M6 13C1 11 2 4 10 4s9 7 3 9c-3 1-6 .5-7 0zM6 13c-2 1-1 3 0 3s2 1 1 2" },
  { id: "wand", name: "Magic wand", key: "w", icon: "M3 17l8-8M13 2v4M11 4h4M16 8v3M14.500 9.500h3M7 3v3M5.500 4.500h3" },
  { id: "brush", name: "Brush", key: "b", icon: "M17 3l-8 8 1.500 1.500L18 4zM9 11c-3 0-3 2-3 3.500S4 17 3 17c3 1 8 .5 7.500-4.500" },
  { id: "eraser", name: "Eraser", key: "e", icon: "M3 13l8-9 6 5-7 8H6zM7 8.500l6 5M10 17h7" },
  { id: "bucket", name: "Paint bucket", key: "g", icon: "M4 10l6-6 6 6-6 6zM8 2l3 3M4 10h12M17 13c1.500 2 1.500 4 0 4s-1.500-2 0-4" },
  { id: "eyedropper", name: "Eyedropper", key: "i", icon: "M12 5l3 3M11 6l-7 7-1 4 4-1 7-7M13 6l2-3c1-1 3 1 2 2l-3 2" },
  { id: "hand", name: "Hand (or hold Space)", key: "h", icon: "M6 11V5c0-1.500 2-1.500 2 0v4-6c0-1.500 2-1.500 2 0v6-5c0-1.500 2-1.500 2 0v6-3c0-1.500 2-1.500 2 0v6c0 3-2 5-4.500 5S7 17 6 15l-2.500-4c-.5-1.500 1-2 2-.5z" },
  { id: "zoom", name: "Zoom (Alt to zoom out)", key: "z", icon: "M8.500 3a5.500 5.500 0 1 0 0 11 5.500 5.500 0 0 0 0-11M12.500 12.500L17 17M6 8.500h5M8.500 6v5" },
];

export interface ToolSettings {
  tool: ToolId;
  foreground: Rgb;
  background: Rgb;
  size: number; hardness: number; opacity: number; flow: number; // the last three in percent
  pressureSize: boolean;
  combine: CombineMode;
  feather: number;
  tolerance: number;
  contiguous: boolean;
  fillGrow: number; // content-aware fill also replaces this many pixels around the selection
  fillNewLayer: boolean;
  snap: boolean; // moving layers catches on edges and centres
  clickPicks: boolean; // the move tool selects the layer under the mouse
}

export const defaultSettings = (): ToolSettings => ({
  tool: "brush", foreground: [0, 0, 0], background: [255, 255, 255],
  size: 60, hardness: 50, opacity: 100, flow: 100, pressureSize: true,
  combine: "replace", feather: 0, tolerance: 32, contiguous: true, fillGrow: 4, fillNewLayer: false,
  snap: true, clickPicks: false,
});

export interface ToolContext {
  editor: Editor;
  settings: ToolSettings;
  /** Draws the outline of a selection while it is being dragged. null clears it. */
  outline(points: Point[] | null): void;
  /** Shows lines where a moving layer has caught on something. */
  guides(xs: number[], ys: number[]): void;
  /** Size of one screen pixel, in image pixels. */
  pixelSize: number;
  settingsChanged(): void;
  say(message: string): void;
}

export interface Pointer extends Point { pressure: number; shift: boolean; alt: boolean; ctrl: boolean }
export interface Drag { move(p: Pointer): void; up(p: Pointer): void }

/** Starts the current tool. Returns what to do while the button is held. */
export function startTool(c: ToolContext, p: Pointer): Drag | null {
  const { editor: e, settings: s } = c, { width: w, height: h } = e.state;
  switch (s.tool) {
    case "brush":
    case "eraser": {
      // On a mask the eraser paints with the background colour instead.
      const color = s.tool === "brush" ? s.foreground : e.editing === "mask" ? s.background : "erase";
      const brush = { size: s.size, hardness: s.hardness / 100, opacity: s.opacity / 100, flow: s.flow / 100, pressureSize: s.pressureSize };
      if (!e.beginStroke(brush, color)) { c.say("Pick a visible layer to paint on."); return null; }
      e.strokeTo(p.x, p.y, p.pressure);
      return { move: (q) => e.strokeTo(q.x, q.y, q.pressure), up: () => e.endStroke() };
    }
    case "move": {
      if (s.clickPicks !== p.ctrl) { // Ctrl does the opposite of the setting
        const hit = e.layerAt(p.x, p.y);
        if (!hit) return null;
        if (p.shift) e.select(hit.id, "pixels", "toggle"); else if (!e.isSelected(hit.id)) e.select(hit.id);
      }
      const snap = snapper(e, 6 * c.pixelSize);
      let mx = 0, my = 0; // whole pixels moved so far
      return {
        move(q) {
          let x = q.x - p.x, y = q.y - p.y;
          if (q.shift) { if (Math.abs(x) > Math.abs(y)) y = 0; else x = 0; }
          const to = s.snap ? snap(x, y) : { x: Math.round(x), y: Math.round(y), xs: [], ys: [] };
          e.moveBy(to.x - mx, to.y - my);
          mx = to.x; my = to.y;
          c.guides(to.xs, to.ys);
        },
        up() { c.guides([], []); e.endGesture(); },
      };
    }
    case "rect":
    case "ellipse": {
      const box = (q: Pointer): Rect => {
        let dx = q.x - p.x, dy = q.y - p.y;
        if (q.shift) { const m = Math.max(Math.abs(dx), Math.abs(dy)); dx = m * (Math.sign(dx) || 1); dy = m * (Math.sign(dy) || 1); }
        return { x: Math.min(p.x, p.x + dx), y: Math.min(p.y, p.y + dy), w: Math.abs(dx), h: Math.abs(dy) };
      };
      const mode = combineMode(s, p);
      return {
        move: (q) => c.outline(s.tool === "rect" ? rectPoints(box(q)) : ellipsePoints(box(q))),
        up(q) {
          c.outline(null);
          const r = box(q);
          if (r.w < 1 || r.h < 1) { if (mode === "replace") e.deselect(); return; }
          finishSelection(c, s.tool === "rect" ? rectSelection(w, h, r) : ellipseSelection(w, h, r), mode);
        },
      };
    }
    case "lasso": {
      const pts: Point[] = [p], mode = combineMode(s, p);
      return {
        move(q) { pts.push({ x: q.x, y: q.y }); c.outline(pts); },
        up() {
          c.outline(null);
          if (pts.length < 3) { if (mode === "replace") e.deselect(); return; }
          finishSelection(c, polygonSelection(w, h, pts), mode);
        },
      };
    }
    case "wand":
      if (inside(p, w, h)) finishSelection(c, wandSelection(e.flatten(), w, h, p.x, p.y, s.tolerance, s.contiguous), combineMode(s, p));
      return null;
    case "bucket": {
      if (!inside(p, w, h)) return null;
      const area = wandSelection(e.flatten(), w, h, p.x, p.y, s.tolerance, s.contiguous);
      const sel = e.state.selection;
      if (sel) for (let i = 0; i < area.length; i++) area[i] = Math.min(area[i], sel[i]);
      e.fill(s.foreground, area);
      return null;
    }
    case "eyedropper": {
      const pick = (q: Pointer) => {
        if (!inside(q, w, h)) return;
        const px = e.flatten({ x: Math.floor(q.x), y: Math.floor(q.y), w: 1, h: 1 });
        if (px[3] === 0) return;
        s[p.alt ? "background" : "foreground"] = [px[0], px[1], px[2]];
        c.settingsChanged();
      };
      pick(p);
      return { move: pick, up() {} };
    }
    default: return null; // hand and zoom belong to the viewport
  }
}

/**
 * Finds small corrections that line the moving layers up with the canvas or with
 * other layers: left, centre and right, and the same for top to bottom.
 */
function snapper(e: Editor, reach: number) {
  const moving = e.selected.flatMap((l) => e.boundsOf(l) ?? []);
  const still = e.state.layers.filter((l) => l.visible && !e.isSelected(l.id)).flatMap((l) => e.boundsOf(l) ?? []);
  const box = moving.length ? moving.reduce(union) : null;
  const xs = [e.canvasRect, ...still].flatMap((r) => [r.x, r.x + r.w / 2, r.x + r.w]);
  const ys = [e.canvasRect, ...still].flatMap((r) => [r.y, r.y + r.h / 2, r.y + r.h]);
  const catchOn = (lines: number[], start: number, size: number, d: number) => {
    let best = reach, to = Math.round(d), line: number[] = [];
    for (const own of [start, start + size / 2, start + size]) for (const l of lines) {
      const off = Math.abs(l - own - d);
      if (off < best) { best = off; to = Math.round(l - own); line = [l]; }
    }
    return { to, line };
  };
  return (dx: number, dy: number) => {
    if (!box) return { x: Math.round(dx), y: Math.round(dy), xs: [], ys: [] };
    const x = catchOn(xs, box.x, box.w, dx), y = catchOn(ys, box.y, box.h, dy);
    return { x: x.to, y: y.to, xs: x.line, ys: y.line };
  };
}

const inside = (p: Point, w: number, h: number) => p.x >= 0 && p.y >= 0 && p.x < w && p.y < h;

/** Shift adds and Alt subtracts, whatever the options bar says. */
function combineMode(s: ToolSettings, p: Pointer): CombineMode {
  if (p.shift && p.alt) return "intersect";
  return p.shift ? "add" : p.alt ? "subtract" : s.combine;
}

function finishSelection(c: ToolContext, mask: ReturnType<typeof rectSelection>, mode: CombineMode): void {
  c.editor.applySelection(c.settings.feather > 0
    ? featherSelection(mask, c.editor.state.width, c.editor.state.height, c.settings.feather) : mask, mode);
}

const rectPoints = (r: Rect): Point[] => [{ x: r.x, y: r.y }, { x: r.x + r.w, y: r.y }, { x: r.x + r.w, y: r.y + r.h }, { x: r.x, y: r.y + r.h }];
const ellipsePoints = (r: Rect): Point[] => Array.from({ length: 72 }, (_, i) => {
  const t = (i / 72) * Math.PI * 2;
  return { x: r.x + (r.w / 2) * (1 + Math.cos(t)), y: r.y + (r.h / 2) * (1 + Math.sin(t)) };
});
