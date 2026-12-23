// Small helpers for building the interface without a framework.
type Props = Record<string, unknown>;

/** el("button", { title: "Undo", onclick: fn }, "Undo") */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k in e) (e as unknown as Props)[k] = v;
    else e.setAttribute(k, String(v));
  }
  e.append(...children);
  return e;
}

const SVG = "http://www.w3.org/2000/svg";
export function svg(tag: string, attrs: Record<string, string>, ...children: Node[]): SVGElement {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.append(...children);
  return e;
}

export function icon(path: string): SVGElement {
  return svg("svg", { viewBox: "0 0 20 20", class: "ps-icon", "aria-hidden": "true" }, svg("path", { d: path }));
}

/** A labelled slider that shows its value. */
export function slider(label: string, min: number, max: number, value: number, unit: string, onInput: (v: number) => void, onDone: () => void = () => {}): HTMLLabelElement {
  const out = el("output", {}, `${value}${unit}`);
  const input = el("input", { type: "range", min, max, step: 1 });
  input.value = String(value);
  input.oninput = () => { out.textContent = `${input.value}${unit}`; onInput(Number(input.value)); };
  input.onchange = onDone;
  return el("label", { className: "ps-slider" }, el("span", {}, label), input, out);
}

export const toHex = (c: readonly number[]) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;
export const fromHex = (h: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
