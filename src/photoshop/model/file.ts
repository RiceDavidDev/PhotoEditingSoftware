// Saves a document with its layers in a ".layers" file:
//   8 bytes   "PESLAYR1"
//   the rest  gzip of: 4-byte header length, JSON header, then raw pixel bytes
import { BLEND_MODES } from "../pixels/blend.ts";
import type { Bytes, DocState, Layer } from "./types.ts";

const MAGIC = "PESLAYR1";
export const MAX_SIDE = 30000;

type LayerInfo = Omit<Layer, "pixels" | "mask" | "origin"> & { hasMask: boolean };
interface Header { width: number; height: number; activeId: number | null; layers: LayerInfo[] }

export async function saveLayers(s: DocState): Promise<Blob> {
  const header: Header = {
    width: s.width, height: s.height, activeId: s.activeId,
    layers: s.layers.map(({ pixels: _p, mask, origin: _o, ...info }) => ({ ...info, hasMask: mask !== null })),
  };
  const json = new TextEncoder().encode(JSON.stringify(header));
  const size = new Uint8Array(4);
  new DataView(size.buffer).setUint32(0, json.length, true);
  const body = new Blob([size, json, ...s.layers.flatMap((l) => (l.mask ? [l.pixels, l.mask] : [l.pixels]))]);
  const packed = await new Response(body.stream().pipeThrough(new CompressionStream("gzip"))).blob();
  return new Blob([MAGIC, packed]);
}

export async function loadLayers(file: Blob): Promise<DocState> {
  if ((await file.slice(0, 8).text()) !== MAGIC) throw new Error("This is not a .layers file.");
  let raw: ArrayBuffer;
  try {
    raw = await new Response(file.slice(8).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  } catch { throw new Error("This .layers file is damaged or incomplete."); }
  try { return parse(raw); } catch { throw new Error("This .layers file is damaged or incomplete."); }
}

function parse(raw: ArrayBuffer): DocState {
  const jsonLength = new DataView(raw).getUint32(0, true);
  const h = JSON.parse(new TextDecoder().decode(new Uint8Array(raw, 4, jsonLength))) as Header;
  const side = (n: unknown) => {
    if (!Number.isInteger(n) || (n as number) < 1 || (n as number) > MAX_SIDE * 2) throw new Error("bad size");
    return n as number;
  };
  let at = 4 + jsonLength;
  const take = (n: number): Bytes => {
    if (at + n > raw.byteLength) throw new Error("too short");
    const b = new Uint8ClampedArray(raw.slice(at, at + n));
    at += n;
    return b;
  };
  const layers = h.layers.map((i): Layer => {
    const w = side(i.w), ht = side(i.h);
    if (!BLEND_MODES.includes(i.blend) || !Number.isInteger(i.id) || !Number.isInteger(i.x) || !Number.isInteger(i.y)) throw new Error("bad layer");
    return {
      id: i.id, name: String(i.name), visible: !!i.visible, opacity: Math.min(1, Math.max(0, Number(i.opacity))),
      blend: i.blend, x: i.x, y: i.y, w, h: ht, maskEnabled: !!i.maskEnabled, origin: null,
      pixels: take(w * ht * 4), mask: i.hasMask ? take(w * ht) : null,
    };
  });
  if (!layers.length) throw new Error("no layers");
  return { width: side(h.width), height: side(h.height), activeId: h.activeId, selection: null, layers };
}
