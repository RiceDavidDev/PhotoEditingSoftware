// Opening and saving. The app window passes in a "host" that shows the Windows
// file dialogs. Without one (in a plain browser) we use the browser's own.
import { MAX_SIDE } from "../model/file.ts";
import type { Bytes, ImagePixels } from "../model/types.ts";
import { el } from "./dom.ts";

export interface FileHost {
  openFile(extensions: string[]): Promise<{ name: string; bytes: Uint8Array } | null>;
  /** Returns where it was saved, or null if cancelled. */
  saveFile(suggestedName: string, bytes: Uint8Array): Promise<string | null>;
}

export const IMAGE_TYPES = ["png", "jpg", "jpeg", "webp", "bmp", "gif", "avif"];

export const browserHost: FileHost = {
  openFile: (extensions) => new Promise((resolve, reject) => {
    const input = el("input", { type: "file", accept: extensions.map((x) => `.${x}`).join() });
    input.onchange = () => {
      const f = input.files?.[0];
      if (!f) resolve(null);
      else f.arrayBuffer().then((b) => resolve({ name: f.name, bytes: new Uint8Array(b) }), reject);
    };
    input.oncancel = () => resolve(null);
    input.click();
  }),
  async saveFile(name, data) {
    const url = URL.createObjectURL(new Blob([data as Uint8Array<ArrayBuffer>]));
    el("a", { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return name;
  },
};

const RAW = /\.(cr2|cr3|crw|nef|nrw|arw|srf|sr2|dng|raf|orf|rw2|pef|srw|3fr|iiq)$/i;

export const baseName = (file: string) => file.replace(/\.[^.]+$/, "") || "Untitled";

export async function decodeImage(name: string, blob: Blob, maxSide: number): Promise<ImagePixels> {
  if (RAW.test(name)) throw new Error(`${name} is a camera RAW file. Open it in the Lightroom side first, then send it here.`);
  let bmp: ImageBitmap;
  try { bmp = await createImageBitmap(blob); } catch { throw new Error(`${name} isn't an image this program can read.`); }
  const { width, height } = bmp, limit = Math.min(maxSide, MAX_SIDE);
  if (width > limit || height > limit) {
    bmp.close();
    throw new Error(`${name} is ${width} x ${height}. The largest side this graphics card can show is ${limit}.`);
  }
  const g = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true })!;
  g.drawImage(bmp, 0, 0);
  bmp.close();
  return { name: baseName(name), width, height, pixels: g.getImageData(0, 0, width, height).data as Bytes };
}

export async function encodeImage(img: ImagePixels, type: "image/png" | "image/jpeg"): Promise<Uint8Array> {
  const c = new OffscreenCanvas(img.width, img.height), g = c.getContext("2d")!;
  g.putImageData(new ImageData(img.pixels, img.width, img.height), 0, 0);
  if (type === "image/jpeg") {
    // JPEG has no transparency, so put white behind the picture.
    g.globalCompositeOperation = "destination-over";
    g.fillStyle = "#fff";
    g.fillRect(0, 0, img.width, img.height);
  }
  return new Uint8Array(await (await c.convertToBlob({ type, quality: 0.93 })).arrayBuffer());
}
