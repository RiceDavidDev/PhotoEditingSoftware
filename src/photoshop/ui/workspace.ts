// Puts the Photoshop window together: menu, options, tools, picture and layers.
import { Editor } from "../model/editor.ts";
import { MAX_SIDE, loadLayers, saveLayers } from "../model/file.ts";
import type { ImagePixels } from "../model/types.ts";
import { el, fromHex, icon, slider, toHex } from "./dom.ts";
import { IMAGE_TYPES, baseName, browserHost, decodeImage, encodeImage } from "./files.ts";
import type { FileHost } from "./files.ts";
import { runFill } from "./fillDialog.ts";
import { LayersPanel } from "./layersPanel.ts";
import { STYLES } from "./styles.ts";
import { TOOLS, defaultSettings } from "./tools.ts";
import type { TransformBox } from "./transformBox.ts";
import { Viewport } from "./viewport.ts";

export interface WorkspaceOptions { host?: FileHost }

export interface PhotoshopWorkspace {
  /** Opens a picture as a new document. Resolves false if the user kept unsaved work. */
  openImage(image: ImagePixels): Promise<boolean>;
  /** The flattened result. */
  exportImage(): ImagePixels;
  hasUnsavedChanges(): boolean;
  dispose(): void;
}

export function mountPhotoshopWorkspace(container: HTMLElement, options: WorkspaceOptions = {}): PhotoshopWorkspace {
  const host = options.host ?? browserHost;
  const settings = defaultSettings();
  let editor = Editor.blank(1600, 1000);
  const starter = editor; // the empty page shown before anything is opened

  // ---- parts of the window --------------------------------------------------
  const menu = el("div", { className: "ps-menu" });
  const optionsBar = el("div", { className: "ps-options" });
  const toolbar = el("div", { className: "ps-tools", ariaLabel: "Tools" });
  const zoomText = el("span"), sizeText = el("span"), message = el("span", { className: "ps-message", role: "status" });
  const status = el("div", { className: "ps-status" }, zoomText, sizeText, message);
  const layers = new LayersPanel(() => void attempt(startTransform));
  const viewport: Viewport = new Viewport(editor, {
    transformChanged,
    settings, settingsChanged: renderTools, say,
    viewChanged: (z) => { zoomText.textContent = `${z < 0.1 ? (z * 100).toFixed(1) : Math.round(z * 100)}%`; },
  });
  const root = el("div", { className: "ps-root" }, el("style", {}, STYLES), menu, optionsBar, toolbar, viewport.root, layers.root, status);
  container.append(root);

  let clearMessage = 0;
  function say(text: string, stay = false): void {
    message.textContent = text;
    clearTimeout(clearMessage);
    if (!stay) clearMessage = window.setTimeout(() => { message.textContent = ""; }, 8000);
  }

  /** Runs something that may fail and shows the reason instead of ignoring it. */
  async function attempt(work: () => Promise<unknown> | void): Promise<void> {
    try { await work(); } catch (err) { say(err instanceof Error ? err.message : String(err)); }
  }

  // ---- document ----------------------------------------------------------------
  function attach(next: Editor): void {
    editor = next;
    editor.events = {
      pixels(buffer, area) { viewport.compositor.markDirty(buffer, area); layers.stale(buffer); viewport.redraw(); },
      changed: refresh,
    };
    editor.maxSide = viewport.compositor.maxSide;
    editor.resampler = viewport.compositor.resample;
    viewport.setEditor(editor);
    refresh();
  }

  function refresh(): void {
    viewport.redraw();
    renderMenu();
    layers.render(editor);
    sizeText.textContent = `${editor.name}${editor.dirty ? " (unsaved changes)" : ""}, ${editor.state.width} x ${editor.state.height}`;
  }

  function checkSize(w: number, h: number): void {
    const limit = Math.min(MAX_SIDE, viewport.compositor.maxSide);
    if (w > limit || h > limit) throw new Error(`This image is ${w} x ${h}. The largest side this graphics card can show is ${limit}.`);
  }

  async function mayReplace(): Promise<boolean> {
    if (!editor.dirty) return true;
    const answer = await ask([el("p", {}, `"${editor.name}" has changes that aren't saved as a .layers file. Opening something else discards them.`)], "Discard changes");
    return answer !== null;
  }

  /** Shows a small form. Resolves to its values, or null if cancelled. */
  function ask(body: Node[], ok: string): Promise<FormData | null> {
    return new Promise((resolve) => {
      const form = el("form", { method: "dialog" }, ...body,
        el("div", { className: "ps-buttons" }, el("button", { type: "button", onclick: () => dialog.close() }, "Cancel"), el("button", { value: "ok" }, ok)));
      const dialog = el("dialog", {}, form);
      dialog.onclose = () => { dialog.remove(); resolve(dialog.returnValue === "ok" ? new FormData(form) : null); };
      root.append(dialog);
      dialog.showModal();
    });
  }

  // ---- commands ------------------------------------------------------------------
  async function newDocument(): Promise<void> {
    const side = (label: string, name: string, value: number) => el("label", {}, label, el("input", { type: "number", name, value: String(value), min: "1", max: String(viewport.compositor.maxSide), required: true }));
    const answer = await ask([side("Width in pixels", "w", 1920), side("Height in pixels", "h", 1080)], "Create");
    if (!answer || !(await mayReplace())) return;
    const w = Number(answer.get("w")), h = Number(answer.get("h"));
    checkSize(w, h);
    attach(Editor.blank(w, h));
  }

  async function openBytes(name: string, blob: Blob): Promise<void> {
    if (name.toLowerCase().endsWith(".layers")) {
      const state = await loadLayers(blob);
      checkSize(state.width, state.height);
      for (const l of state.layers) checkSize(l.w, l.h);
      if (await mayReplace()) attach(Editor.fromState(baseName(name), state));
    } else {
      const image = await decodeImage(name, blob, viewport.compositor.maxSide);
      if (await mayReplace()) attach(Editor.fromImage(image));
    }
  }

  const toBlob = (b: Uint8Array) => new Blob([b as Uint8Array<ArrayBuffer>]);

  async function open(): Promise<void> {
    const f = await host.openFile([...IMAGE_TYPES, "layers"]);
    if (f) await openBytes(f.name, toBlob(f.bytes));
  }
  async function place(): Promise<void> {
    const f = await host.openFile(IMAGE_TYPES);
    if (f) editor.placeImage(await decodeImage(f.name, toBlob(f.bytes), viewport.compositor.maxSide), true);
    if (f) startTransform();
  }
  /**
   * Files dragged in from a folder. Like Photoshop: with a picture open, each one
   * becomes a new layer. On the untouched starting page, the first one opens.
   * A .layers file is a whole document, so it always opens.
   */
  async function dropFiles(files: File[]): Promise<void> {
    const failed: string[] = [];
    say("");
    let added = 0;
    for (const f of files) {
      try {
        const isDocument = f.name.toLowerCase().endsWith(".layers");
        if (isDocument || (editor === starter && !editor.dirty)) await openBytes(f.name, f);
        else {
          const target = editor;
          const image = await decodeImage(f.name, f, viewport.compositor.maxSide);
          if (target !== editor) continue; // another document was opened meanwhile
          editor.placeImage(image, true);
          added++;
        }
      } catch (err) { failed.push(err instanceof Error ? err.message : String(err)); }
    }
    if (failed.length) say(failed.join(" "));
    else if (added === 1) say("Added as a new layer.");
    else if (added) say( `Added ${added} new layers.`);
    if (added === 1) startTransform(); // like Photoshop, ready to resize straight away
  }
  async function save(): Promise<void> {
    const saving = editor, undoAt = saving.undoLabel;
    const blob = await saveLayers(saving.state);
    const where = await host.saveFile(`${saving.name}.layers`, new Uint8Array(await blob.arrayBuffer()));
    if (!where) return;
    if (saving.undoLabel === undoAt) saving.dirty = false;
    say(`Saved ${where}`);
    refresh();
  }
  async function exportAs(type: "image/png" | "image/jpeg"): Promise<void> {
    const data = await encodeImage(exportImage(), type);
    const where = await host.saveFile(`${editor.name}.${type === "image/png" ? "png" : "jpg"}`, data);
    if (where) say(`Exported ${where}`);
  }
  function startTransform(): void {
    viewport.beginTransform();
    // A click on a button leaves it focused, and Enter would press it again.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  }

  let transforming = false;
  /** The frame opened, moved or closed. */
  function transformChanged(): void {
    const t = viewport.transform, open = t !== null;
    if (open !== transforming) {
      transforming = open;
      // Until it is applied, other edits would pull the layers out from under it.
      layers.root.inert = toolbar.inert = open;
      say(open ? "Drag a handle to resize, or outside the frame to rotate. Ctrl+drag a corner to distort, or a side to skew." : "", open);
      renderMenu();
      renderTools();
    } else if (t) showTransformNumbers();
  }

  async function contentAwareFill(): Promise<void> {
    const job = editor.prepareFill(settings.fillGrow, settings.fillNewLayer);
    const filled = await runFill(root, job.input);
    if (filled) editor.applyFill(job, filled);
  }
  const exportImage = (): ImagePixels => ({ name: editor.name, width: editor.state.width, height: editor.state.height, pixels: editor.flatten() });

  // ---- menu, options and toolbar ----------------------------------------------------
  function renderMenu(): void {
    const b = (text: string, title: string, run: () => Promise<unknown> | void, enabled = true) => el("button", { title, disabled: !enabled || (viewport.transform !== null && !title.startsWith("Fit ") && !title.startsWith("Actual ")), onclick: () => void attempt(run) }, text);
    const gap = () => el("span", { className: "ps-gap" });
    const sel = editor.state.selection !== null;
    menu.replaceChildren(
      b("New", "New image (Ctrl+N)", newDocument), b("Open", "Open a picture or .layers file (Ctrl+O)", open),
      b("Place", "Add a picture as a new layer", place),
      b("Save", "Save with all layers as a .layers file (Ctrl+S)", save),
      b("Export PNG", "Export a flat PNG", () => exportAs("image/png")), b("Export JPEG", "Export a flat JPEG", () => exportAs("image/jpeg")),
      gap(),
      b("Undo", editor.undoLabel ? `Undo ${editor.undoLabel} (Ctrl+Z)` : "Nothing to undo", () => editor.undo(), !!editor.undoLabel),
      b("Redo", editor.redoLabel ? `Redo ${editor.redoLabel} (Ctrl+Shift+Z)` : "Nothing to redo", () => editor.redo(), !!editor.redoLabel),
      gap(),
      b("Select all", "Ctrl+A", () => editor.selectAll()), b("Deselect", "Ctrl+D", () => editor.deselect(), sel),
      b("Invert selection", "Ctrl+Shift+I", () => editor.invertSelected(), sel),
      b("Fill", "Fill the layer or selection with the front colour (Alt+Backspace)", () => editor.fill(settings.foreground)),
      b("Content-aware fill", "Replace the selected area with a match for its surroundings (Shift+Backspace)", contentAwareFill, sel),
      b("Clear", "Erase the layer or selection (Delete)", () => editor.clearSelected()),
      gap(),
      b("Fit", "Fit in window (Ctrl+0)", () => viewport.fit()), b("100%", "Actual pixels (Ctrl+1)", () => viewport.actualSize()),
    );
  }

  function renderTools(): void {
    toolbar.replaceChildren(...TOOLS.map((t) => el("button", {
      className: t.id === settings.tool ? "on" : "", title: `${t.name} (${t.key.toUpperCase()})`, ariaLabel: t.name, ariaPressed: String(t.id === settings.tool),
      onclick: () => { settings.tool = t.id; renderTools(); },
    }, icon(t.icon))));
    const color = (which: "foreground" | "background", title: string) => {
      const i = el("input", { type: "color", title, ariaLabel: title });
      i.value = toHex(settings[which]);
      i.oninput = () => { settings[which] = fromHex(i.value); };
      return i;
    };
    toolbar.append(el("div", { className: "ps-colors" }, color("foreground", "Front colour (X swaps, D resets)"), color("background", "Back colour")));

    const t = settings.tool;
    const percent = (label: string, key: "hardness" | "opacity" | "flow", min: number) => slider(label, min, 100, settings[key], "%", (v) => { settings[key] = v; });
    const check = (label: string, key: "contiguous" | "pressureSize" | "fillNewLayer" | "snap" | "clickPicks") => {
      const i = el("input", { type: "checkbox", checked: settings[key] });
      i.onchange = () => { settings[key] = i.checked; };
      return el("label", {}, i, label);
    };
    if (viewport.transform) {
      optionsBar.replaceChildren(...transformOptions(viewport.transform));
      return;
    }
    const parts: Node[] = [el("strong", {}, TOOLS.find((x) => x.id === t)!.name.replace(/ \(.*/, ""))];
    if (t === "brush" || t === "eraser") {
      parts.push(slider("Size", 1, 1000, settings.size, " px", (v) => { settings.size = v; viewport.updateCursor(); }),
        percent("Hardness", "hardness", 0), percent("Opacity", "opacity", 1), percent("Flow", "flow", 1), check("Pen pressure changes size", "pressureSize"));
    }
    if (t === "rect" || t === "ellipse" || t === "lasso" || t === "wand") {
      const mode = el("select", {}, ...(["replace", "add", "subtract", "intersect"] as const).map((m) => el("option", { value: m }, { replace: "New selection", add: "Add (Shift)", subtract: "Subtract (Alt)", intersect: "Intersect (Shift+Alt)" }[m])));
      mode.value = settings.combine;
      mode.onchange = () => { settings.combine = mode.value as typeof settings.combine; };
      parts.push(el("label", {}, "Mode", mode), slider("Feather", 0, 200, settings.feather, " px", (v) => { settings.feather = v; }));
    }
    if (t === "wand" || t === "bucket") parts.push(slider("Tolerance", 0, 255, settings.tolerance, "", (v) => { settings.tolerance = v; }), check("Connected areas only", "contiguous"));
    if (t === "rect" || t === "ellipse" || t === "lasso" || t === "wand") {
      parts.push(el("span", { className: "ps-gap" }), slider("Fill edge", 0, 50, settings.fillGrow, " px", (v) => { settings.fillGrow = v; }), check("Fill on a new layer", "fillNewLayer"));
    }
    if (t === "move") {
      const run = (text: string, title: string, go: () => void) => el("button", { title, onclick: () => void attempt(go) }, text);
      parts.push(
        el("div", { className: "ps-buttons" },
          run("Transform", "Resize, rotate or distort (Ctrl+T)", startTransform),
          run("Flip across", "Swap left and right", () => editor.flip("x")), run("Flip down", "Swap top and bottom", () => editor.flip("y")),
          run("Turn right", "Rotate a quarter turn clockwise", () => editor.rotateQuarter(1))),
        el("label", { title: "One layer lines up with the canvas. Several line up with each other" }, "Align",
          el("div", { className: "ps-buttons" }, ...(["left", "center", "right", "top", "middle", "bottom"] as const).map((edge) => run(edge[0].toUpperCase() + edge.slice(1), `Align ${edge}`, () => editor.align(edge))))),
        el("label", { title: "Needs three or more selected layers" }, "Space out",
          el("div", { className: "ps-buttons" }, run("Across", "Even spacing left to right", () => editor.distribute("x")), run("Down", "Even spacing top to bottom", () => editor.distribute("y")))),
        check("Snap", "snap"), check("Click picks the layer", "clickPicks"));
    }
    optionsBar.replaceChildren(...parts);
    viewport.updateCursor();
  }

  let showTransformNumbers = () => {};

  function transformOptions(t: TransformBox): Node[] {
    const box = (label: string, run: (v: number) => void, min: string) => {
      const i = el("input", { type: "number", min, step: "any" });
      i.onchange = () => { if (Number.isFinite(i.valueAsNumber)) run(i.valueAsNumber); showTransformNumbers(); };
      return { i, view: el("label", {}, label, i) };
    };
    const w = box("Width", (v) => { if (v >= 1) t.setSize(v, t.keepShape ? (t.height * v) / t.width : t.height); }, "1");
    const h = box("Height", (v) => { if (v >= 1) t.setSize(t.keepShape ? (t.width * v) / t.height : t.width, v); }, "1");
    const a = box("Angle", (v) => t.setAngle(v), "-360");
    const round = (v: number) => String(Math.round(v * 10) / 10 || 0);
    showTransformNumbers = () => { w.i.value = round(t.width); h.i.value = round(t.height); a.i.value = round(t.angle); };
    showTransformNumbers();
    const keep = el("input", { type: "checkbox", checked: t.keepShape });
    keep.onchange = () => { t.keepShape = keep.checked; };
    const b = (text: string, title: string, onclick: () => void, className = "") => el("button", { title, onclick, className }, text);
    return [
      el("strong", {}, "Transform"), w.view, h.view, el("label", { title: "Hold Shift to do the opposite" }, keep, "Keep shape"), a.view,
      el("div", { className: "ps-buttons" }, b("Flip across", "Swap left and right", () => t.flip("x")), b("Flip down", "Swap top and bottom", () => t.flip("y")),
        b("Turn left", "A quarter turn anticlockwise", () => t.turn(-1)), b("Turn right", "A quarter turn clockwise", () => t.turn(1))),
      el("div", { className: "ps-buttons" }, b("Apply", "Enter", () => viewport.endTransform(true), "main"), b("Cancel", "Escape", () => viewport.endTransform(false))),
    ];
  }

  // ---- keyboard --------------------------------------------------------------------------
  const ctrlKeys: Record<string, () => Promise<unknown> | void> = {
    z: () => editor.undo(), "shift+z": () => editor.redo(), y: () => editor.redo(),
    a: () => editor.selectAll(), d: () => editor.deselect(), "shift+i": () => editor.invertSelected(),
    j: () => editor.layerFromSelection(), "shift+j": () => editor.layerFromSelection(true), t: startTransform, e: () => editor.mergeDown(), "shift+n": () => editor.addLayer(),
    "[": () => editor.reorder(-1), "]": () => editor.reorder(1),
    n: newDocument, o: open, s: save,
    "0": () => viewport.fit(), "1": () => viewport.actualSize(), "=": () => viewport.zoomBy(1.5), "-": () => viewport.zoomBy(1 / 1.5),
  };

  function keyDown(e: KeyboardEvent): void {
    const t = e.target;
    if (root.querySelector("dialog[open]")) return;
    if (t instanceof HTMLInputElement && ["text", "number"].includes(t.type)) return;
    const key = e.key.toLowerCase();
    if (key === " ") { e.preventDefault(); viewport.spaceHeld = true; viewport.updateCursor(); return; }
    const arrow = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] }[key], far = e.shiftKey ? 10 : 1;
    if (viewport.transform && !viewport.dragging) {
      const zooming = (e.ctrlKey || e.metaKey) && ["0", "1", "=", "-"].includes(key);
      if (key === "enter" && !(t instanceof HTMLButtonElement)) viewport.endTransform(true);
      else if (key === "escape") viewport.endTransform(false);
      else if (arrow) viewport.transform.nudge(arrow[0] * far, arrow[1] * far);
      else if (zooming) void ctrlKeys[key]();
      else return;
      e.preventDefault();
      return;
    }
    if (viewport.dragging) return; // don't change layers in the middle of a stroke
    let run: (() => Promise<unknown> | void) | undefined;
    if (e.ctrlKey || e.metaKey) run = ctrlKeys[(e.shiftKey ? "shift+" : "") + key];
    else if (key === "backspace" && e.altKey) run = () => editor.fill(settings.foreground);
    else if (key === "backspace" && e.shiftKey) run = contentAwareFill;
    else if (key === "delete" || key === "backspace") run = () => editor.clearSelected();
    else if (arrow && settings.tool === "move" && !(t instanceof HTMLInputElement) && !(t instanceof HTMLSelectElement)) run = () => editor.moveBy(arrow[0] * far, arrow[1] * far);
    else if (key === "x") run = () => { [settings.foreground, settings.background] = [settings.background, settings.foreground]; renderTools(); };
    else if (key === "d") run = () => { settings.foreground = [0, 0, 0]; settings.background = [255, 255, 255]; renderTools(); };
    else if (key === "[" || key === "]") run = () => {
      const step = Math.max(1, Math.round(settings.size * 0.15));
      settings.size = Math.min(1000, Math.max(1, settings.size + (key === "]" ? step : -step)));
      renderTools();
    };
    else if (!e.altKey && !(t instanceof HTMLSelectElement)) {
      const tool = TOOLS.find((x) => x.key === key);
      if (tool) run = () => { settings.tool = tool.id; renderTools(); };
    }
    if (run) { e.preventDefault(); void attempt(run); }
  }
  const keyUp = (e: KeyboardEvent) => { if (e.key === " ") { viewport.spaceHeld = false; viewport.updateCursor(); } };
  const blur = () => { viewport.spaceHeld = false; viewport.updateCursor(); };
  // Paste a copied picture to add it as a layer.
  function paste(e: ClipboardEvent): void {
    const f = [...(e.clipboardData?.files ?? [])].find((x) => x.type.startsWith("image/"));
    if (f && !viewport.transform) void attempt(async () => editor.placeImage(await decodeImage("Pasted image.png", f, viewport.compositor.maxSide)));
  }
  const dropHint = el("div", { className: "ps-drop-hint" });
  root.append(dropHint);
  // While a file hovers, dragover repeats several times a second. If it goes quiet,
  // the drag ended somewhere else, so the hint must not stay behind.
  let hintTimer = 0;
  const hideHint = () => { clearTimeout(hintTimer); root.classList.remove("ps-drop"); };
  const canDrop = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files") && !viewport.dragging && !viewport.transform && !root.querySelector("dialog[open]");
  root.ondragover = (e) => {
    e.preventDefault(); // without this the window refuses the drop
    const ok = canDrop(e);
    if (e.dataTransfer) e.dataTransfer.dropEffect = ok ? "copy" : "none";
    dropHint.textContent = editor === starter && !editor.dirty ? "Drop to open" : "Drop to add as a new layer";
    root.classList.toggle("ps-drop", ok);
    clearTimeout(hintTimer);
    hintTimer = window.setTimeout(hideHint, 1000);
  };
  // Also fires when moving between buttons and panels, so check it really left.
  root.ondragleave = (e) => { if (!(e.relatedTarget instanceof Node && root.contains(e.relatedTarget))) hideHint(); };
  root.ondrop = (e) => {
    e.preventDefault();
    hideHint();
    if (canDrop(e)) void attempt(() => dropFiles([...e.dataTransfer!.files]));
  };
  document.addEventListener("keydown", keyDown);
  document.addEventListener("keyup", keyUp);
  document.addEventListener("paste", paste);
  window.addEventListener("blur", blur);

  renderTools();
  attach(editor);

  return {
    async openImage(image) {
      checkSize(image.width, image.height);
      if (!(await mayReplace())) return false;
      attach(Editor.fromImage(image));
      return true;
    },
    exportImage,
    hasUnsavedChanges: () => editor.dirty,
    dispose() {
      document.removeEventListener("keydown", keyDown);
      document.removeEventListener("keyup", keyUp);
      document.removeEventListener("paste", paste);
      window.removeEventListener("blur", blur);
      clearTimeout(clearMessage);
      clearTimeout(hintTimer);
      viewport.dispose();
      root.remove();
    },
  };
}
