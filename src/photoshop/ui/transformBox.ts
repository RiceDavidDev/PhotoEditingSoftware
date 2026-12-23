// The frame with handles for resizing and rotating layers.
//
// While it is open nothing in the document changes. The graphics card draws the
// layers on the frame's current corners. Apply then redraws them once, at full
// quality, as a single undo step.
import type { Warp } from "../gpu/compositor.ts";
import { Editor } from "../model/editor.ts";
import type { TransformStart } from "../model/editor.ts";
import type { Point } from "../model/types.ts";
import { apply, inverseQuadMatrix, isUpright, isUsable, mapQuad, quadBounds, quadCenter } from "../pixels/transform.ts";
import type { Quad } from "../pixels/transform.ts";
import type { Drag, Pointer } from "./tools.ts";

/** corner 0-3 clockwise from top-left, side 0-3 clockwise from the top. */
type Handle = { kind: "corner" | "side"; i: number } | { kind: "move" } | { kind: "rotate" };

const middle = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const rotated = (q: Quad, c: Point, a: number): Quad => mapQuad(q, (p) => ({
  x: c.x + (p.x - c.x) * Math.cos(a) - (p.y - c.y) * Math.sin(a), y: c.y + (p.x - c.x) * Math.sin(a) + (p.y - c.y) * Math.cos(a),
}));

export class TransformBox {
  quad: Quad;
  keepShape = true;
  readonly editor: Editor;
  private readonly start: TransformStart;
  private readonly changed: () => void;

  constructor(editor: Editor, changed: () => void) {
    this.editor = editor;
    this.start = editor.beginTransform();
    this.quad = this.start.quad;
    this.changed = changed;
  }

  apply(): void { this.editor.commitTransform(this.start, this.quad); }

  /** What the graphics card should draw for each layer right now. */
  warps(): Map<number, Warp> {
    const quads = Editor.transformed(this.start, this.quad);
    return new Map(this.start.items.map((item, i) => [item.id, { ...item.origin, quad: quads[i] }]));
  }

  private set(q: Quad): void {
    if (!isUsable(q)) return; // ignore a drag that would fold or flatten the layer
    this.quad = q;
    this.changed();
  }

  // ---- the numbers in the options bar -------------------------------------------

  get width(): number { return distance(this.quad[0], this.quad[1]); }
  get height(): number { return distance(this.quad[0], this.quad[3]); }
  /** Degrees clockwise, -180 to 180. */
  get angle(): number { return (Math.atan2(this.quad[1].y - this.quad[0].y, this.quad[1].x - this.quad[0].x) * 180) / Math.PI; }

  setSize(width: number, height: number): void {
    this.set(this.scaled(quadCenter(this.quad), width / this.width, height / this.height));
  }
  setAngle(degrees: number): void { this.set(rotated(this.quad, quadCenter(this.quad), ((degrees - this.angle) * Math.PI) / 180)); }
  flip(axis: "x" | "y"): void {
    const b = quadBounds(this.quad);
    this.set(mapQuad(this.quad, (p) => (axis === "x" ? { x: 2 * b.x + b.w - p.x, y: p.y } : { x: p.x, y: 2 * b.y + b.h - p.y })));
  }
  turn(by: 1 | -1): void {
    const q = rotated(this.quad, quadCenter(this.quad), (by * Math.PI) / 2);
    this.set(isUpright(q) ? mapQuad(q, (p) => ({ x: Math.round(p.x), y: Math.round(p.y) })) : q);
  }
  nudge(dx: number, dy: number): void { this.set(mapQuad(this.quad, (p) => ({ x: p.x + dx, y: p.y + dy }))); }

  /** Scales along the frame's own sides, so a tilted frame keeps its angle. */
  private scaled(anchor: Point, kx: number, ky: number, q: Quad = this.quad): Quad {
    const { along, from } = axes(q);
    return mapQuad(q, (p) => {
      const [a, b] = along({ x: p.x - anchor.x, y: p.y - anchor.y });
      const d = from(a * kx, b * ky);
      return { x: anchor.x + d.x, y: anchor.y + d.y };
    });
  }

  // ---- dragging -------------------------------------------------------------------

  /** `near` is how close counts as touching a handle, in image pixels. */
  handleAt(p: Point, near: number): Handle {
    const q = this.quad;
    for (let i = 0; i < 4; i++) if (distance(p, q[i]) <= near) return { kind: "corner", i };
    for (let i = 0; i < 4; i++) {
      const a = q[i], b = q[(i + 1) % 4], t = ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / distance(a, b) ** 2;
      if (t > 0 && t < 1 && distance(p, { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }) <= near * 0.7) return { kind: "side", i };
    }
    const m = inverseQuadMatrix(q, 1, 1), inside = m[6] * p.x + m[7] * p.y + m[8] > 0 ? apply(m, p) : { x: -1, y: -1 };
    return { kind: inside.x >= 0 && inside.y >= 0 && inside.x <= 1 && inside.y <= 1 ? "move" : "rotate" };
  }

  cursorAt(p: Point, near: number): string {
    const h = this.handleAt(p, near);
    if (h.kind === "move") return "move";
    if (h.kind === "rotate") return "alias";
    // Pick the arrow that points away from the centre, whatever the tilt.
    const c = quadCenter(this.quad), at = h.kind === "corner" ? this.quad[h.i] : middle(this.quad[h.i], this.quad[(h.i + 1) % 4]);
    const turns = Math.round(Math.atan2(at.y - c.y, at.x - c.x) / (Math.PI / 4));
    return ["ew-resize", "nwse-resize", "ns-resize", "nesw-resize"][((turns % 4) + 4) % 4];
  }

  drag(from: Pointer, near: number): Drag {
    const q0 = this.quad, h = this.handleAt(from, near), center = quadCenter(q0);
    let move: (p: Pointer) => Quad;
    if (h.kind === "move") {
      move = (p) => {
        let dx = Math.round(p.x - from.x), dy = Math.round(p.y - from.y);
        if (p.shift) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
        return mapQuad(q0, (c) => ({ x: c.x + dx, y: c.y + dy }));
      };
    } else if (h.kind === "rotate") {
      const angleOf = (p: Point) => Math.atan2(p.y - center.y, p.x - center.x);
      const tilt = Math.atan2(q0[1].y - q0[0].y, q0[1].x - q0[0].x), step = Math.PI / 12;
      move = (p) => {
        let turn = angleOf(p) - angleOf(from);
        if (p.shift) turn = Math.round((tilt + turn) / step) * step - tilt; // 15 degree steps
        return rotated(q0, center, turn);
      };
    } else if (h.kind === "corner") {
      const grab = q0[h.i], opposite = q0[(h.i + 2) % 4];
      move = (p) => {
        const to = { x: grab.x + p.x - from.x, y: grab.y + p.y - from.y };
        if (p.ctrl) return q0.map((c, i) => (i === h.i ? to : c)) as Quad; // distort: only this corner moves
        const anchor = p.alt ? center : opposite, { along } = axes(q0);
        const [a, b] = along({ x: grab.x - anchor.x, y: grab.y - anchor.y }), [a2, b2] = along({ x: to.x - anchor.x, y: to.y - anchor.y });
        if (this.keepShape === p.shift) return this.scaled(anchor, a2 / a, b2 / b, q0);
        const d = { x: grab.x - anchor.x, y: grab.y - anchor.y };
        const k = ((to.x - anchor.x) * d.x + (to.y - anchor.y) * d.y) / (d.x * d.x + d.y * d.y);
        return this.scaled(anchor, k, k, q0);
      };
    } else {
      const a = h.i, b = (h.i + 1) % 4, grab = middle(q0[a], q0[b]), opposite = middle(q0[(a + 2) % 4], q0[(b + 2) % 4]);
      move = (p) => {
        const dx = p.x - from.x, dy = p.y - from.y;
        if (p.ctrl) return q0.map((c, i) => (i === a || i === b ? { x: c.x + dx, y: c.y + dy } : c)) as Quad; // skew: this side slides
        const anchor = p.alt ? center : opposite, { along } = axes(q0), side = h.i % 2 === 0 ? 1 : 0;
        const was = along({ x: grab.x - anchor.x, y: grab.y - anchor.y })[side], now = along({ x: grab.x + dx - anchor.x, y: grab.y + dy - anchor.y })[side];
        return side ? this.scaled(anchor, 1, now / was, q0) : this.scaled(anchor, now / was, 1, q0);
      };
    }
    return {
      move: (p) => {
        const q = move(p);
        // Straight frames land on whole pixels, which keeps their edges sharp.
        this.set(isUpright(q) ? mapQuad(q, (c) => ({ x: Math.round(c.x), y: Math.round(c.y) })) : q);
      },
      up() {},
    };
  }

  /** The frame and its handles, as an SVG path in screen units. */
  outline(toScreen: (p: Point) => Point): { frame: string; handles: string } {
    const s = mapQuad(this.quad, toScreen), at = (p: Point) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
    const square = (p: Point) => `M${at({ x: p.x - 4, y: p.y - 4 })}h8v8h-8z`;
    return { frame: `M${s.map(at).join("L")}Z`, handles: s.flatMap((p, i) => [p, middle(p, s[(i + 1) % 4])]).map(square).join("") };
  }
}

/** Splits a movement into "along the top edge" and "along the left edge", and back. */
function axes(q: Quad) {
  const ux = q[1].x - q[0].x, uy = q[1].y - q[0].y, vx = q[3].x - q[0].x, vy = q[3].y - q[0].y, det = ux * vy - uy * vx;
  return {
    along: (d: Point): [number, number] => [(d.x * vy - d.y * vx) / det, (ux * d.y - uy * d.x) / det],
    from: (a: number, b: number): Point => ({ x: ux * a + vx * b, y: uy * a + vy * b }),
  };
}
