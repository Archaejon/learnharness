/** The ```plot block: function graphs with parameter sliders, drawn as SVG. */
type Engine = typeof import("./engine.ts");
export interface PlotFunction { name: string; variable: string; expression: string; label: string }
export interface PlotParam { name: string; value: number; min?: number; max?: number }
export interface PlotSpec { title: string; functions: PlotFunction[]; params: PlotParam[]; x: [string, string]; y?: [string, string]; points: [number, number][]; problems: string[] }

const NUM = String.raw`[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?`;
export function parsePlot(source: string): PlotSpec {
  const spec: PlotSpec = { title: "", functions: [], params: [], x: ["-10", "10"], points: [], problems: [] };
  for (const raw of source.split("\n")) {
    const line = raw.replace(/\s+#.*$/, "").trim();
    if (!line || line.startsWith("#")) continue;
    let m: RegExpMatchArray | null;
    if ((m = line.match(/^title\s*:\s*(.+)$/i))) spec.title = m[1]!;
    else if ((m = line.match(/^([xy])\s*:\s*(.+?)\s*\.\.\s*(.+)$/i))) { if (m[1]!.toLowerCase() === "x") spec.x = [m[2]!, m[3]!]; else spec.y = [m[2]!, m[3]!]; }
    else if ((m = line.match(/^points?\s*:\s*(.+)$/i))) {
      for (const p of m[1]!.matchAll(new RegExp(String.raw`\(\s*(${NUM})\s*[,;]\s*(${NUM})\s*\)`, "gi"))) spec.points.push([Number(p[1]), Number(p[2])]);
    }
    else if ((m = line.match(new RegExp(String.raw`^([A-Za-z_]\w*)\s*=\s*(${NUM})\s*(?:(?:in\s*)?[\[(]\s*(${NUM})\s*(?:,|;|\.\.)\s*(${NUM})\s*[\])])?$`, "i"))) && m[1] !== "y") {
      const p: PlotParam = { name: m[1]!, value: Number(m[2]) };
      if (m[3] !== undefined && Number(m[4]) > Number(m[3])) { p.min = Number(m[3]); p.max = Number(m[4]); p.value = Math.min(p.max, Math.max(p.min, p.value)); }
      spec.params.push(p);
    }
    else if ((m = line.match(/^([A-Za-z_]\w*)\s*\(\s*([A-Za-z_]\w*)\s*\)\s*=\s*(.+)$/))) spec.functions.push({ name: m[1]!, variable: m[2]!, expression: m[3]!, label: `${m[1]}(${m[2]}) = ${m[3]}` });
    else if ((m = line.match(/^y\s*=\s*(.+)$/))) spec.functions.push({ name: "", variable: "x", expression: m[1]!, label: `y = ${m[1]}` });
    else spec.functions.push({ name: "", variable: "x", expression: line, label: `y = ${line}` });
  }
  if (spec.functions.length > 6) { spec.functions.length = 6; spec.problems.push("Only the first six curves are drawn."); }
  if (spec.params.filter(p => p.min !== undefined).length > 6) spec.problems.push("Only the first six sliders are shown.");
  if (!spec.functions.length && !spec.points.length) spec.problems.push("Nothing to plot: add a line such as y = sin(x).");
  return spec;
}

export const COLORS = ["#4c9be8", "#e8a23c", "#5dbb7a", "#d86c8f", "#a78bfa", "#4cc3c7"];
const W = 640, H = 360, M = { l: 52, r: 14, t: 12, b: 30 };
function ticks(lo: number, hi: number, target: number): number[] {
  const raw = (hi - lo) / target, pow = 10 ** Math.floor(Math.log10(raw)), f = raw / pow;
  const step = (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * pow;
  const out: number[] = [];
  // Counted, not accumulated: past 1e16 adding the step no longer moves the value.
  const start = Math.ceil(lo / step) * step;
  if (!Number.isFinite(step) || step <= 0 || !Number.isFinite(start)) return out;
  for (let k = 0; k < 40; k++) { const v = start + k * step; if (v > hi + step * 1e-9) break; out.push(Math.abs(v) < step * 1e-9 ? 0 : v); }
  return out;
}
const fmt = (v: number) => { const a = Math.abs(v); return a !== 0 && (a >= 1e5 || a < 1e-3) ? v.toExponential(1).replace("e+", "e") : String(Number(v.toPrecision(4))); };
const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export interface Compiled { spec: PlotSpec; sample(values: Record<string, number>): Drawn; problems: string[] }
export interface Drawn { svg: string; x: [number, number]; y: [number, number]; at(x: number): (number | null)[] }
/** Compile once; redraw cheaply as sliders move. */
export function compilePlot(engine: Engine, spec: PlotSpec): Compiled {
  const problems = [...spec.problems];
  const names = new Set(spec.functions.map(f => f.name).filter(Boolean));
  const compiled = spec.functions.map(f => {
    try {
      const node = engine.parse(f.expression, names);
      const have = new Set([f.variable, ...names, ...spec.params.map(p => p.name)]);
      const missing = engine.variables(node).filter(n => !have.has(n));
      if (missing.length) problems.push(`${f.label}: ${missing.join(", ")} ${missing.length === 1 ? "has" : "have"} no value. Add a line such as ${missing[0]} = 1.`);
      return { f, code: node.compile() };
    }
    catch (error) { problems.push(`${f.label}: ${error instanceof Error ? error.message : String(error)}`); return null; }
  }).filter((c): c is NonNullable<typeof c> => c !== null);
  const bound = (text: string, fallback: number) => { try { const v = engine.evaluate(engine.parse(text)); return typeof v === "number" && Number.isFinite(v) ? v : fallback; } catch { return fallback; } };
  let x0 = bound(spec.x[0], -10), x1 = bound(spec.x[1], 10);
  if (!(x1 > x0)) { x0 = -10; x1 = 10; problems.push("The x range was not usable; -10..10 is shown."); }
  const fixedY = spec.y ? [bound(spec.y[0], NaN), bound(spec.y[1], NaN)] as [number, number] : undefined;
  return { spec, problems, sample(values) {
    const scope: Record<string, unknown> = { ...values };
    const fns = compiled.map(({ f, code }) => {
      const fn = (x: number): number => { try { const v = code.evaluate({ ...scope, [f.variable]: x }); return typeof v === "number" ? v : NaN; } catch { return NaN; } };
      if (f.name) scope[f.name] = fn;
      return fn;
    });
    const N = 480, xs = Array.from({ length: N + 1 }, (_, k) => x0 + ((x1 - x0) * k) / N);
    const series = fns.map(fn => xs.map(fn));
    let y0: number, y1: number;
    if (fixedY && fixedY[1] > fixedY[0]) [y0, y1] = fixedY;
    else {
      const all = [...series.flat(), ...spec.points.map(p => p[1])].filter(Number.isFinite).sort((a, b) => a - b);
      if (!all.length) { y0 = -1; y1 = 1; }
      else {
        // Ignore the far tails, so one asymptote does not flatten everything else.
        const q = (p: number) => all[Math.min(all.length - 1, Math.floor(p * (all.length - 1)))]!;
        const lo = q(0.03), hi = q(0.97), span = hi - lo || Math.abs(hi) || 1;
        y0 = Math.max(all[0]!, lo - span * 0.6); y1 = Math.min(all[all.length - 1]!, hi + span * 0.6);
        if (y1 - y0 < 1e-12) { y0 -= 1; y1 += 1; }
        const pad = (y1 - y0) * 0.06; y0 -= pad; y1 += pad;
      }
    }
    const px = (x: number) => M.l + ((x - x0) / (x1 - x0)) * (W - M.l - M.r), py = (y: number) => H - M.b - ((y - y0) / (y1 - y0)) * (H - M.t - M.b);
    const parts: string[] = [];
    for (const v of ticks(x0, x1, 8)) parts.push(`<line class="lh-plot-grid" x1="${px(v).toFixed(1)}" x2="${px(v).toFixed(1)}" y1="${M.t}" y2="${H - M.b}"/><text class="lh-plot-tick" x="${px(v).toFixed(1)}" y="${H - M.b + 16}" text-anchor="middle">${fmt(v)}</text>`);
    for (const v of ticks(y0, y1, 6)) parts.push(`<line class="lh-plot-grid" x1="${M.l}" x2="${W - M.r}" y1="${py(v).toFixed(1)}" y2="${py(v).toFixed(1)}"/><text class="lh-plot-tick" x="${M.l - 6}" y="${(py(v) + 4).toFixed(1)}" text-anchor="end">${fmt(v)}</text>`);
    if (y0 < 0 && y1 > 0) parts.push(`<line class="lh-plot-axis" x1="${M.l}" x2="${W - M.r}" y1="${py(0).toFixed(1)}" y2="${py(0).toFixed(1)}"/>`);
    if (x0 < 0 && x1 > 0) parts.push(`<line class="lh-plot-axis" x1="${px(0).toFixed(1)}" x2="${px(0).toFixed(1)}" y1="${M.t}" y2="${H - M.b}"/>`);
    parts.push(`<rect class="lh-plot-frame" x="${M.l}" y="${M.t}" width="${W - M.l - M.r}" height="${H - M.t - M.b}"/>`);
    const clip = `lh-plot-clip-${Math.random().toString(36).slice(2, 9)}`;
    parts.push(`<clipPath id="${clip}"><rect x="${M.l}" y="${M.t}" width="${W - M.l - M.r}" height="${H - M.t - M.b}"/></clipPath><g clip-path="url(#${clip})">`);
    series.forEach((ys, i) => {
      let d = "", pen = false, prev = NaN;
      ys.forEach((y, k) => {
        // Lift the pen at gaps and across jumps that look like an asymptote.
        const jump = pen && Math.abs(y - prev) > (y1 - y0) * 2;
        if (!Number.isFinite(y) || jump) { pen = false; if (!Number.isFinite(y)) { prev = NaN; return; } }
        const yy = Math.max(y0 - (y1 - y0) * 3, Math.min(y1 + (y1 - y0) * 3, y));
        d += `${pen ? "L" : "M"}${px(xs[k]!).toFixed(1)} ${py(yy).toFixed(1)}`; pen = true; prev = y;
      });
      if (d) parts.push(`<path class="lh-plot-line" data-curve="${i}" stroke="${COLORS[i % COLORS.length]}" d="${d}"/>`);
    });
    for (const [x, y] of spec.points) parts.push(`<circle class="lh-plot-point" cx="${px(x).toFixed(1)}" cy="${py(y).toFixed(1)}" r="4"/>`);
    parts.push("</g>");
    const label = spec.title || compiled.map(c => c.f.label).join("; ") || "Plot";
    return { svg: `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(`Graph: ${label}`)}" xmlns="http://www.w3.org/2000/svg">${parts.join("")}</svg>`, x: [x0, x1], y: [y0, y1], at: x => fns.map(fn => { const v = fn(x); return Number.isFinite(v) ? v : null; }) };
  } };
}

/** Mount an interactive plot. Returns cleanup. */
export function mountPlot(container: HTMLElement, engine: Engine, source: string): () => void {
  const doc = container.ownerDocument, spec = parsePlot(source), plot = compilePlot(engine, spec);
  const root = doc.createElement("figure"); root.className = "lh-plot";
  const el = (tag: string, cls: string, text?: string) => { const n = doc.createElement(tag); n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  if (spec.title) root.append(el("figcaption", "lh-plot-title", spec.title));
  const legend = el("div", "lh-plot-legend");
  plot.spec.functions.forEach((f, i) => { const item = el("span", "lh-plot-key"); const sw = el("span", "lh-plot-swatch"); sw.style.background = COLORS[i % COLORS.length]!; item.append(sw, el("span", "", f.label)); legend.append(item); });
  const canvas = el("div", "lh-plot-canvas"), readout = el("div", "lh-plot-readout", " "), controls = el("div", "lh-plot-controls");
  readout.setAttribute("aria-live", "off");
  const values: Record<string, number> = Object.fromEntries(spec.params.map(p => [p.name, p.value]));
  let drawn: Drawn;
  const draw = () => { drawn = plot.sample(values); canvas.innerHTML = drawn.svg; };
  for (const p of spec.params.filter(p => p.min !== undefined).slice(0, 6)) {
    const row = el("label", "lh-plot-slider"), out = el("output", "lh-plot-value", fmt(p.value)), input = doc.createElement("input");
    input.type = "range"; input.min = String(p.min); input.max = String(p.max); { const raw = (p.max! - p.min!) / 100, pow = 10 ** Math.floor(Math.log10(raw)), f = raw / pow; input.step = String(Number(((f < 2 ? 1 : f < 5 ? 2 : 5) * pow).toPrecision(1))); } input.value = String(p.value);
    input.setAttribute("aria-label", p.name);
    input.addEventListener("input", () => { values[p.name] = Number(input.value); out.textContent = fmt(values[p.name]!); draw(); });
    row.append(el("span", "lh-plot-name", p.name), input, out); controls.append(row);
  }
  const move = (event: PointerEvent) => {
    const box = canvas.getBoundingClientRect(); if (!box.width) return;
    const sx = ((event.clientX - box.left) / box.width) * W, x = drawn.x[0] + ((sx - M.l) / (W - M.l - M.r)) * (drawn.x[1] - drawn.x[0]);
    if (x < drawn.x[0] || x > drawn.x[1]) { readout.textContent = " "; return; }
    const ys = drawn.at(x);
    readout.textContent = `x = ${fmt(x)}` + ys.map((y, i) => `   ${plot.spec.functions[i]?.name || (ys.length > 1 ? `y${i + 1}` : "y")} = ${y === null ? "—" : fmt(y)}`).join("");
  };
  canvas.addEventListener("pointermove", move);
  canvas.addEventListener("pointerleave", () => { readout.textContent = " "; });
  draw();
  root.append(legend, canvas, readout);
  if (controls.childElementCount) root.append(controls);
  for (const problem of plot.problems) root.append(el("div", "lh-plot-problem", problem));
  container.append(root);
  return () => root.remove();
}
