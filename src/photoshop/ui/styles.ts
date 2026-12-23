// Neutral greys on purpose: a coloured interface changes how you see the photo.
export const STYLES = `
.ps-root { --bg:#1e1e1e; --panel:#2b2b2b; --line:#3d3d3d; --text:#e4e4e4; --dim:#a8a8a8; --on:#4a90d9;
  display:grid; grid-template:auto auto 1fr auto / 44px 1fr 250px; grid-template-areas:"menu menu menu" "opts opts opts" "tools view layers" "status status status";
  width:100%; height:100%; overflow:hidden; background:var(--bg); color:var(--text); font:13px/1.4 "Segoe UI",system-ui,sans-serif; user-select:none; position:relative; }
.ps-root *, .ps-root *::before { box-sizing:border-box; }
.ps-root button { background:#3a3a3a; color:inherit; border:1px solid var(--line); border-radius:4px; padding:4px 9px; font:inherit; cursor:pointer; }
.ps-root button:hover:not(:disabled) { background:#484848; }
.ps-root button:disabled { opacity:.4; cursor:default; }
.ps-root :focus-visible { outline:2px solid var(--on); outline-offset:1px; }
.ps-root select, .ps-root input[type=text], .ps-root input[type=number] { background:#1b1b1b; color:inherit; border:1px solid var(--line); border-radius:4px; padding:3px 6px; font:inherit; min-width:0; }
.ps-root input[type=range] { accent-color:var(--on); min-width:0; }
.ps-menu, .ps-options { display:flex; flex-wrap:wrap; align-items:center; gap:6px 8px; padding:6px 10px; background:var(--panel); border-bottom:1px solid var(--line); }
.ps-menu { grid-area:menu; } .ps-options { grid-area:opts; min-height:40px; gap:6px 16px; }
.ps-gap { width:1px; height:20px; background:var(--line); margin:0 4px; }
.ps-options label { display:flex; align-items:center; gap:6px; }
.ps-options strong { font-weight:600; min-width:100px; }
.ps-options .ps-slider input { width:100px; }
.ps-slider output { min-width:42px; text-align:right; color:var(--dim); font-variant-numeric:tabular-nums; }
.ps-tools { grid-area:tools; background:var(--panel); border-right:1px solid var(--line); padding:6px 4px; display:flex; flex-direction:column; align-items:center; gap:3px; overflow-y:auto; }
.ps-tools > button { width:34px; height:32px; padding:0; background:none; border-color:transparent; display:grid; place-items:center; flex:none; }
.ps-root .ps-tools > button.on { background:var(--on); color:#fff; }
.ps-icon { width:20px; height:20px; fill:none; stroke:currentColor; stroke-width:1.3; stroke-linecap:round; stroke-linejoin:round; }
.ps-colors { position:relative; width:34px; height:36px; margin-top:8px; flex:none; }
.ps-colors input { position:absolute; width:23px; height:23px; padding:0; border:1px solid #fff; border-radius:2px; background:none; cursor:pointer; }
.ps-colors input::-webkit-color-swatch-wrapper { padding:0; } .ps-colors input::-webkit-color-swatch { border:0; border-radius:0; }
.ps-colors input:first-child { left:0; top:0; z-index:1; } .ps-colors input:last-child { right:0; bottom:0; }
.ps-viewport { grid-area:view; position:relative; overflow:hidden; min-width:0; min-height:0; touch-action:none; }
.ps-canvas, .ps-overlay { position:absolute; inset:0; width:100%; height:100%; display:block; }
.ps-overlay, .ps-brush-ring { pointer-events:none; }
.ps-outline { fill:none; stroke:#fff; stroke-width:1; stroke-dasharray:4 4; filter:drop-shadow(0 0 1px #000); }
.ps-guide { stroke:#f0f; stroke-width:1; }
.ps-frame { fill:none; stroke:var(--on); stroke-width:1.5; }
.ps-handles { fill:#fff; stroke:var(--on); stroke-width:1.5; }
.ps-options input[type=number] { width:76px; }
.ps-options .ps-buttons { flex-wrap:nowrap; }
.ps-options .ps-buttons button { padding:4px 7px; }
.ps-root button.main { background:var(--on); border-color:var(--on); color:#fff; }
.ps-brush-ring { position:absolute; left:0; top:0; display:none; border:1px solid #fff; border-radius:50%; box-shadow:0 0 0 1px #0009, inset 0 0 0 1px #0009; }
.ps-layers { grid-area:layers; background:var(--panel); border-left:1px solid var(--line); padding:10px; display:flex; flex-direction:column; gap:8px; min-height:0; overflow-y:auto; }
.ps-layers h2 { font-size:13px; font-weight:600; margin:0; }
.ps-layers .ps-slider, .ps-field { display:grid; grid-template-columns:54px 1fr auto; align-items:center; gap:6px; }
.ps-field select { grid-column:2 / 4; }
.ps-layer-list { list-style:none; margin:0; padding:0; flex:1 1 120px; min-height:120px; overflow-y:auto; border:1px solid var(--line); border-radius:4px; background:#242424; }
.ps-layer { display:flex; align-items:center; gap:6px; padding:4px 6px; border-bottom:1px solid var(--line); }
.ps-layer.active { background:#3b4855; }
.ps-layer.also { background:#323b44; }
.ps-layer.drop-above { box-shadow:inset 0 2px 0 var(--on); } .ps-layer.drop-below { box-shadow:inset 0 -2px 0 var(--on); }
.ps-layers[inert], .ps-tools[inert] { opacity:.45; }
.ps-layer.hidden .ps-eye { opacity:.3; }
.ps-root .ps-layer button { background:none; border-color:transparent; padding:2px; flex:none; }
.ps-root .ps-layer .ps-thumb { width:42px; height:42px; display:grid; place-items:center; border:2px solid transparent; }
.ps-root .ps-layer .ps-thumb.on { border-color:var(--on); }
.ps-thumb canvas { background:repeating-conic-gradient(#ccc 0 25%, #fff 0 50%) 0 0 / 8px 8px; display:block; }
.ps-root .ps-layer .ps-name { flex:1 1 0; min-width:0; text-align:left; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.ps-layer input { flex:1 1 0; }
.ps-buttons { display:flex; flex-wrap:wrap; gap:5px; }
.ps-hint { margin:0; color:var(--dim); min-height:36px; }
.ps-status { grid-area:status; display:flex; gap:18px; padding:4px 10px; background:var(--panel); border-top:1px solid var(--line); color:var(--dim); font-variant-numeric:tabular-nums; white-space:nowrap; overflow:hidden; }
.ps-message { color:var(--text); }
.ps-root dialog { background:var(--panel); color:var(--text); border:1px solid var(--line); border-radius:8px; padding:18px; }
.ps-root dialog::backdrop { background:#0008; }
.ps-root dialog form { display:grid; gap:12px; } .ps-root dialog label { display:flex; justify-content:space-between; gap:16px; align-items:center; }
.ps-root dialog .ps-buttons { justify-content:flex-end; } .ps-root dialog p { margin:0; max-width:320px; }
.ps-root progress { width:280px; accent-color:var(--on); }
.ps-drop-hint { display:none; position:absolute; inset:0; z-index:10; place-items:center; pointer-events:none; background:#000a; border:3px solid var(--on); font-size:22px; }
.ps-drop .ps-drop-hint { display:grid; }
`;
