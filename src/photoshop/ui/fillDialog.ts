// Shows progress while a content-aware fill runs, with a Cancel button.
// The dialog also blocks the rest of the window, so the picture can't change
// underneath the fill.
import type { Bytes } from "../model/types.ts";
import type { FillInput } from "../pixels/contentFill.ts";
import type { FillMessage } from "../pixels/contentFill.worker.ts";
import { el } from "./dom.ts";

/** Resolves to the filled pixels, or null if cancelled. */
export function runFill(root: HTMLElement, input: FillInput): Promise<Bytes | null> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("../pixels/contentFill.worker.ts", import.meta.url), { type: "module" });
    const bar = el("progress", { max: 1, value: 0, ariaLabel: "Fill progress" });
    const dialog = el("dialog", {}, el("form", { method: "dialog" },
      el("p", {}, "Filling from the surroundings"), bar, el("div", { className: "ps-buttons" }, el("button", {}, "Cancel"))));
    const finish = (then: () => void) => { worker.terminate(); dialog.remove(); then(); };
    worker.onmessage = (e: MessageEvent<FillMessage>) => {
      const m = e.data;
      if ("progress" in m) bar.value = m.progress;
      else if ("result" in m) finish(() => resolve(m.result));
      else finish(() => reject(new Error(m.error)));
    };
    worker.onerror = () => finish(() => reject(new Error("The fill stopped unexpectedly.")));
    dialog.onclose = () => finish(() => resolve(null)); // Cancel or Escape
    root.append(dialog);
    dialog.showModal();
    worker.postMessage(input);
  });
}
