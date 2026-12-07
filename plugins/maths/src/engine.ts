/** Shared by the backend (grading, calculator tool) and the browser (preview, plots). */
import { create, all, type MathNode, type EvalFunction } from "mathjs";

const math = create(all!, {});
const parseRaw = math.parse.bind(math);
const simplifyRaw = math.simplify.bind(math);
const derivativeRaw = math.derivative.bind(math);
const rationalizeRaw = math.rationalize.bind(math);
// Typed text must not reach functions that load code, define things or re-enter the parser.
const blocked = (name: string) => () => { throw new Error(`${name} is not available here.`); };
math.import(Object.fromEntries(["import", "createUnit", "evaluate", "parse", "simplify", "derivative", "resolve", "reviver", "parser", "compile", "chain", "help", "config"].map(n => [n, blocked(n)])), { override: true });

export const MAX_INPUT = 600;
const CONSTANTS = new Set(["pi", "e", "i", "tau", "phi", "Infinity", "NaN", "true", "false", "null", "E", "PI", "LN2", "LN10", "LOG2E", "LOG10E", "SQRT2", "SQRT1_2"]);

/** Small tidy-ups for how people type maths; everything else is mathjs syntax. */
export function tidy(text: string): string {
  return text.replace(/²/g, "^2").replace(/³/g, "^3").normalize("NFKC")
    .replace(/[−–—]/g, "-").replace(/[×·⋅]/g, "*").replace(/÷/g, "/").replace(/π/g, "pi").replace(/√\s*\(/g, "sqrt(").replace(/√\s*([\w.]+)/g, "sqrt($1)")
    .replace(/∞/g, "Infinity").replace(/≤/g, "<=").replace(/≥/g, ">=").replace(/\*\*/g, "^")
    .replace(/\bln\s*\(/g, "log(").replace(/\barc(sin|cos|tan)\b/g, "a$1")
    .trim();
}
export function parse(text: string, known?: ReadonlySet<string>): MathNode {
  const source = tidy(text);
  if (!source) throw new Error("Nothing to read yet.");
  if (source.length > MAX_INPUT) throw new Error("That is too long.");
  const isFn = (name: string | undefined) => !!name && (known?.has(name) || typeof (math as unknown as Record<string, unknown>)[name] === "function");
  type Fn = { type: string; fn?: { name?: string }; args?: MathNode[] };
  // x(x + 1) means x times (x + 1) unless x is a function.
  const node = parseRaw(source).transform(n => {
    const f = n as unknown as Fn;
    if (f.type === "FunctionNode" && f.fn?.name && !isFn(f.fn.name) && f.args?.length === 1) return new math.OperatorNode("*", "multiply", [new math.SymbolNode(f.fn.name), new math.ParenthesisNode(f.args[0]!)], true);
    return n;
  });
  node.traverse(n => {
    const f = n as unknown as Fn;
    if (f.type === "FunctionAssignmentNode" || f.type === "AssignmentNode" || f.type === "BlockNode") throw new Error("Write an expression, not a definition.");
    if (f.type === "FunctionNode" && !isFn(f.fn?.name)) throw new Error(`Unknown function: ${f.fn?.name ?? "?"}`);
  });
  return node;
}
export function tex(text: string): string {
  const eq = splitEquation(text);
  if (eq) return `${parse(eq[0]).toTex({ parenthesis: "auto" })} = ${parse(eq[1]).toTex({ parenthesis: "auto" })}`;
  return parse(text).toTex({ parenthesis: "auto" });
}
/** Free symbols: names that are not constants, units used as functions, or function names. */
export function variables(node: MathNode): string[] {
  const names = new Set<string>();
  node.traverse((n, path, parent) => {
    if ((n as { type: string }).type !== "SymbolNode") return;
    if (path === "fn" && (parent as { type?: string } | null)?.type === "FunctionNode") return;
    const name = (n as unknown as { name: string }).name;
    if (!CONSTANTS.has(name)) names.add(name);
  });
  return [...names].sort();
}
/** "lhs = rhs" with a single plain equals sign, else null. */
export function splitEquation(text: string): [string, string] | null {
  const source = tidy(text);
  const parts = source.split(/(?<![<>=!])=(?!=)/);
  return parts.length === 2 && parts[0]!.trim() && parts[1]!.trim() ? [parts[0]!, parts[1]!] : null;
}
export function splitList(text: string): string[] {
  const source = tidy(text).replace(/^[\[({]\s*([\s\S]*?)\s*[\])}]$/, (whole, inner: string) => /[\[\](){}]/.test(inner) ? whole : inner);
  const parts: string[] = []; let depth = 0, current = "";
  for (const ch of source) {
    if ("([{".includes(ch)) depth++; else if (")]}".includes(ch)) depth--;
    if ((ch === "," || ch === ";") && depth === 0) { parts.push(current); current = ""; } else current += ch;
  }
  parts.push(current);
  // "x = 2, x = -3" and "x = 2 or -3" are both just the values.
  return parts.flatMap(p => p.split(/\b(?:or|and)\b/)).map(p => p.replace(/^\s*[A-Za-z_]\w*\s*=(?!=)/, "").trim()).filter(Boolean);
}

type Value = unknown;
const isUnit = (v: Value): v is { toNumber(unit: string): number; formatUnits(): string; equalBase(o: unknown): boolean } => (v as { isUnit?: boolean })?.isUnit === true;
const isCollection = (v: Value) => Array.isArray(v) || (v as { isMatrix?: boolean })?.isMatrix === true;
const shape = (v: Value): number[] => { const s = (math.size as (x: unknown) => unknown)(v); return (Array.isArray(s) ? s : (s as { valueOf(): number[] }).valueOf()); };
function magnitude(v: Value): number {
  if (typeof v === "number") return Math.abs(v);
  if (typeof v === "boolean") return v ? 1 : 0;
  if ((v as { isComplex?: boolean })?.isComplex || (v as { isBigNumber?: boolean })?.isBigNumber || (v as { isFraction?: boolean })?.isFraction) return Number(math.abs(v as never));
  return NaN;
}
export function evaluate(node: MathNode | EvalFunction, scope: Record<string, unknown> = {}): Value {
  const code = "compile" in node ? (node as MathNode).compile() : node;
  return code.evaluate({ ...scope });
}
export function format(v: Value, precision = 10): string {
  if (typeof v === "function") return "(a function)";
  return math.format(v as never, { precision });
}
export interface Tolerance { relative: number; absolute: number }
const within = (a: number, b: number, t: Tolerance) => Math.abs(a - b) <= Math.max(t.absolute, t.relative * Math.max(Math.abs(a), Math.abs(b)));

/** Compare two evaluated values: numbers, complex numbers, quantities with units, vectors and matrices. */
export function sameValue(a: Value, b: Value, t: Tolerance): { same: boolean; note?: string } {
  if (isUnit(a) || isUnit(b)) {
    if (!isUnit(a) || !isUnit(b)) return { same: false, note: isUnit(a) ? "A unit was given where a plain number was expected." : "The unit is missing." };
    if (!a.equalBase(b)) return { same: false, note: "The unit measures a different kind of quantity." };
    const unit = b.formatUnits();
    return { same: within(a.toNumber(unit), b.toNumber(unit), t) };
  }
  if (isCollection(a) || isCollection(b)) {
    if (!isCollection(a) || !isCollection(b)) return { same: false, note: "The shapes differ." };
    const sa = shape(a), sb = shape(b);
    if (sa.join("x") !== sb.join("x")) return { same: false, note: `The shapes differ (${sa.join("×")} against ${sb.join("×")}).` };
    const flat = (v: Value) => (math.flatten as (x: unknown) => { valueOf(): Value[] })(v).valueOf();
    const fa = flat(a), fb = flat(b);
    return { same: fa.every((x, i) => sameValue(x, fb[i], t).same) };
  }
  const diff = magnitude(math.subtract(a as never, b as never));
  const size = Math.max(magnitude(a), magnitude(b));
  if (Number.isNaN(diff)) return { same: false };
  return { same: diff <= Math.max(t.absolute, t.relative * size) };
}

/** Deterministic sample points, so the same answer always gets the same verdict. */
function* samples(names: string[], count: number): Generator<Record<string, number>> {
  let seed = 0x2f6e2b1;
  const next = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
  const spans: [number, number][] = [[0.3, 2.7], [-3, 3], [1.1, 9], [0.05, 0.95], [-9, -0.5]];
  for (let k = 0; k < count; k++) {
    const [lo, hi] = spans[k % spans.length]!;
    yield Object.fromEntries(names.map(n => [n, lo + (hi - lo) * next()]));
  }
}
export type Relation = "equal" | "constant-difference" | "constant-ratio";
/** Are two expressions the same function? Tested at many points; `relation` loosens it for
 * antiderivatives (any constant apart) and equations (any constant multiple). */
export function equivalent(a: MathNode, b: MathNode, relation: Relation = "equal", scope: Record<string, unknown> = {}): { same: boolean; tested: number; counter?: Record<string, number> } {
  const names = [...new Set([...variables(a), ...variables(b)])].filter(n => !(n in scope));
  const ca = a.compile(), cb = b.compile();
  const t: Tolerance = { relative: 1e-7, absolute: 1e-9 };
  let tested = 0, fixed: number | undefined;
  for (const point of samples(names, 60)) {
    let va: Value, vb: Value;
    try { va = ca.evaluate({ ...scope, ...point }); vb = cb.evaluate({ ...scope, ...point }); } catch { continue; }
    const ma = magnitude(va), mb = magnitude(vb);
    if (isCollection(va) || isCollection(vb) || isUnit(va) || isUnit(vb)) {
      if (relation !== "equal") continue;
      tested++;
      if (!sameValue(va, vb, t).same) return { same: false, tested, counter: point };
      if (!names.length) break; else continue;
    }
    if (!Number.isFinite(ma) || !Number.isFinite(mb)) continue;
    tested++;
    if (relation === "equal") { if (!sameValue(va, vb, t).same) return { same: false, tested, counter: point }; }
    else {
      if (typeof va !== "number" || typeof vb !== "number") continue;
      if (relation === "constant-ratio" && (Math.abs(va) < 1e-9 || Math.abs(vb) < 1e-9)) { if (Math.abs(va) > 1e-6 || Math.abs(vb) > 1e-6) return { same: false, tested, counter: point }; tested--; continue; }
      const k = relation === "constant-difference" ? va - vb : va / vb;
      if (fixed === undefined) fixed = k;
      else if (!within(k, fixed, { relative: 1e-6, absolute: 1e-8 })) return { same: false, tested, counter: point };
    }
    if (!names.length && relation === "equal") break;
    if (tested >= 12) break;
  }
  if (relation === "constant-ratio" && fixed === undefined) return { same: false, tested };
  return { same: tested >= (names.length ? 4 : 1), tested };
}

export type Kind = "number" | "expression" | "equation" | "list";
export interface CheckSpec { kind: Kind; expected: string; tolerance?: number; absoluteTolerance?: number; anyConstant?: boolean; ordered?: boolean }
export interface CheckResult {
  status: "correct" | "incorrect" | "unreadable";
  /** What the learner typed, as read. */
  answer: string;
  expected: string;
  note?: string;
  answerValue?: string;
  expectedValue?: string;
}
/** Grade one typed answer. Never throws for a bad learner answer; throws for a bad expected answer. */
export function check(spec: CheckSpec, answerText: string): CheckResult {
  const base = { answer: tidy(answerText), expected: tidy(spec.expected) };
  const t: Tolerance = { relative: spec.tolerance ?? (spec.kind === "expression" || spec.kind === "equation" ? 1e-7 : 1e-3), absolute: spec.absoluteTolerance ?? 1e-9 };
  const unreadable = (error: unknown): CheckResult => ({ ...base, status: "unreadable", note: error instanceof Error ? error.message : String(error) });
  const verdict = (same: boolean, extra: Partial<CheckResult> = {}): CheckResult => ({ ...base, status: same ? "correct" : "incorrect", ...extra });
  if (base.answer.length > MAX_INPUT) return unreadable(new Error("That is too long."));
  if (spec.kind === "number") {
    const expected = evaluate(parse(spec.expected));
    let got: Value;
    try {
      const eq = splitEquation(answerText);
      const node = parse(eq && /^\s*[A-Za-z_]\w*\s*$/.test(eq[0]) ? eq[1] : answerText);
      const free = variables(node).filter(n => { try { evaluate(parseRaw(n)); return false; } catch { return true; } });
      if (free.length) return verdict(false, { note: `The answer should be a value, but it still contains ${free.join(", ")}.` });
      got = evaluate(node);
    } catch (error) { return unreadable(error); }
    const r = sameValue(got, expected, t);
    return verdict(r.same, { ...(r.note ? { note: r.note } : {}), answerValue: format(got), expectedValue: format(expected) });
  }
  if (spec.kind === "list") {
    const want = splitList(spec.expected).map(p => evaluate(parse(p)));
    let got: Value[];
    try { got = splitList(answerText).map(p => evaluate(parse(p))); } catch (error) { return unreadable(error); }
    const values = { answerValue: got.map(v => format(v)).join(", "), expectedValue: want.map(v => format(v)).join(", ") };
    if (got.length !== want.length) return verdict(false, { ...values, note: `${got.length} value${got.length === 1 ? "" : "s"} given, ${want.length} expected.` });
    if (spec.ordered) return verdict(got.every((v, i) => sameValue(v, want[i], t).same), values);
    const left = [...want];
    for (const v of got) {
      const at = left.findIndex(w => sameValue(v, w, t).same);
      if (at < 0) return verdict(false, values);
      left.splice(at, 1);
    }
    return verdict(true, values);
  }
  if (spec.kind === "equation") {
    const want = splitEquation(spec.expected);
    if (!want) throw new Error("The expected answer of an equation question must contain one equals sign.");
    const wantNode = parseRaw(`(${want[0]}) - (${want[1]})`);
    const eq = splitEquation(answerText);
    if (!eq) return verdict(false, { note: "An equation with one equals sign was expected." });
    try {
      parse(eq[0]); parse(eq[1]);
      const gotNode = parseRaw(`(${eq[0]}) - (${eq[1]})`);
      return verdict(equivalent(gotNode, wantNode, "constant-ratio").same);
    } catch (error) { return unreadable(error); }
  }
  const wantNode = parse(splitEquation(spec.expected)?.[1] ?? spec.expected);
  try {
    const eq = splitEquation(answerText);
    const gotNode = parse(eq && /^\s*[A-Za-z_]\w*(\([^)]*\))?\s*$/.test(eq[0]) ? eq[1] : answerText);
    const extra = variables(gotNode).filter(n => !variables(wantNode).includes(n));
    const r = equivalent(gotNode, wantNode, spec.anyConstant ? "constant-difference" : "equal");
    if (!r.tested) return unreadable(new Error("That could not be worked out as a number anywhere."));
    // With "+ C" allowed, the learner's own constant is one more free symbol; set it to zero.
    if (!r.same && spec.anyConstant && extra.length === 1) {
      const again = equivalent(gotNode, wantNode, "constant-difference", { [extra[0]!]: 0 });
      if (again.same) return verdict(true);
    }
    return verdict(r.same, r.counter && Object.keys(r.counter).length ? { note: `They differ, for example at ${Object.entries(r.counter).map(([k, v]) => `${k} = ${Number(v.toPrecision(3))}`).join(", ")}.` } : {});
  } catch (error) { return unreadable(error); }
}

// ---------- calculator ----------
function fn1(expression: string, variable: string, scope: Record<string, unknown> = {}): (x: number) => number {
  const eq = splitEquation(expression);
  const code = (eq ? parseRaw(`(${tidy(eq[0])}) - (${tidy(eq[1])})`) : parse(expression)).compile();
  return x => { const v = code.evaluate({ ...scope, [variable]: x }); return typeof v === "number" ? v : NaN; };
}
/** Adaptive Simpson. */
export function integrate(f: (x: number) => number, a: number, b: number, eps = 1e-10): number {
  const simpson = (fa: number, fm: number, fb: number, h: number) => (h / 6) * (fa + 4 * fm + fb);
  const step = (a: number, b: number, fa: number, fm: number, fb: number, whole: number, eps: number, depth: number): number => {
    const m = (a + b) / 2, lm = (a + m) / 2, rm = (m + b) / 2, flm = f(lm), frm = f(rm);
    const left = simpson(fa, flm, fm, m - a), right = simpson(fm, frm, fb, b - m), delta = left + right - whole;
    if (depth <= 0 || Math.abs(delta) <= 15 * eps) return left + right + delta / 15;
    return step(a, m, fa, flm, fm, left, eps / 2, depth - 1) + step(m, b, fm, frm, fb, right, eps / 2, depth - 1);
  };
  const fa = f(a), fb = f(b), fm = f((a + b) / 2);
  return step(a, b, fa, fm, fb, simpson(fa, fm, fb, b - a), eps, 40);
}
/** Every sign change on a grid, refined by bisection. */
export function roots(f: (x: number) => number, from: number, to: number, steps = 2000): number[] {
  const found: number[] = [];
  const add = (x: number) => { if (!found.some(r => Math.abs(r - x) <= 1e-7 * Math.max(1, Math.abs(x)))) found.push(x); };
  let x0 = from, y0 = f(x0);
  for (let k = 1; k <= steps; k++) {
    const x1 = from + ((to - from) * k) / steps, y1 = f(x1);
    if (y0 === 0) add(x0);
    else if (Number.isFinite(y0) && Number.isFinite(y1) && y0 * y1 < 0) {
      let a = x0, b = x1, ya = y0;
      for (let n = 0; n < 80; n++) { const m = (a + b) / 2, ym = f(m); if (ya * ym <= 0) b = m; else { a = m; ya = ym; } }
      const r = (a + b) / 2;
      // A sign change across a pole is not a root.
      if (Math.abs(f(r)) < 1e-6 * Math.max(1, Math.abs(y0), Math.abs(y1))) add(r);
    }
    x0 = x1; y0 = y1;
  }
  if (y0 === 0) add(x0);
  return found;
}
export interface Operation { op: string; expression: string; variable?: string; from?: number; to?: number; at?: number; other?: string; scope?: Record<string, number> }
export const OPERATIONS = ["evaluate", "simplify", "expand", "derivative", "integrate", "solve", "compare", "table"] as const;
/** One calculator step for the agents; returns plain text. */
export function calculate(o: Operation): string {
  const scope = o.scope ?? {};
  const variable = o.variable ?? "x";
  switch (o.op) {
    case "evaluate": return format(evaluate(parse(o.expression), scope), 12);
    case "simplify": return simplifyRaw(parse(o.expression), scope).toString();
    case "expand": return rationalizeRaw(parse(o.expression), scope).toString();
    case "derivative": {
      const d = derivativeRaw(parse(o.expression), variable);
      return o.at === undefined ? d.toString() : `${d.toString()}; at ${variable} = ${o.at}: ${format(evaluate(d, { ...scope, [variable]: o.at }), 12)}`;
    }
    case "integrate": {
      if (o.from === undefined || o.to === undefined) throw new Error("integrate needs from and to. For an antiderivative, differentiate your candidate and use compare.");
      return format(integrate(fn1(o.expression, variable, scope), o.from, o.to), 10);
    }
    case "solve": {
      const from = o.from ?? -100, to = o.to ?? 100;
      const found = roots(fn1(o.expression, variable, scope), from, to);
      return found.length ? `${variable} ≈ ${found.map(r => format(r, 10)).join(", ")} (real roots found in [${from}, ${to}])` : `No real root found in [${from}, ${to}].`;
    }
    case "compare": {
      if (!o.other) throw new Error("compare needs other.");
      const r = equivalent(parse(o.expression), parse(o.other), "equal", scope);
      if (r.same) return "Equivalent (equal at every test point).";
      const apart = equivalent(parse(o.expression), parse(o.other), "constant-difference", scope);
      return apart.same ? "Not equal, but they differ only by a constant." : `Not equivalent${r.counter && Object.keys(r.counter).length ? ` (they differ at ${Object.entries(r.counter).map(([k, v]) => `${k} = ${Number(v.toPrecision(4))}`).join(", ")})` : ""}.`;
    }
    case "table": {
      const from = o.from ?? 0, to = o.to ?? 10, f = fn1(o.expression, variable, scope);
      return Array.from({ length: 11 }, (_, k) => from + ((to - from) * k) / 10).map(x => `${variable} = ${format(x, 6)}: ${format(f(x), 8)}`).join("\n");
    }
    default: throw new Error(`Unknown operation: ${o.op}. Use one of ${OPERATIONS.join(", ")}.`);
  }
}
