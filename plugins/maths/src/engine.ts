/** Shared by the backend (grading, calculator tool) and the browser (preview, plots). */
import { create, all, type MathNode, type EvalFunction } from "mathjs";

const math = create(all!, {});
const parseRaw = math.parse.bind(math);
const simplifyRaw = math.simplify.bind(math);
const derivativeRaw = math.derivative.bind(math);
const rationalizeRaw = math.rationalize.bind(math);
// Typed text must not reach functions that load code, define things or re-enter the parser.
const blocked = (name: string) => () => { throw new Error(`${name} is not available here.`); };
// "config" is refused by name in parse() instead: mathjs calls it itself (eigs, bignumber gamma).
const BLOCKED = ["import", "createUnit", "evaluate", "parse", "simplify", "derivative", "resolve", "reviver", "parser", "compile", "chain", "help"];
math.import(Object.fromEntries(BLOCKED.map(n => [n, blocked(n)])), { override: true });
const REFUSED = new Set([...BLOCKED, "config", "rationalize", "simplifyCore", "simplifyConstant", "symbolicEqual", "leafCount"]);
/** What a learner's answer may call. Anything else (ranges, big matrix builders, combinatorics) can take
 * the grader down with one short line, and no answer needs it. */
const ANSWER_FUNCTIONS = new Set(["sqrt", "cbrt", "nthRoot", "abs", "exp", "log", "log10", "log2", "pow", "sin", "cos", "tan", "sec", "csc", "cot", "asin", "acos", "atan", "atan2",
  "sinh", "cosh", "tanh", "asinh", "acosh", "atanh", "sign", "floor", "ceil", "round", "min", "max", "mod", "gcd", "lcm", "re", "im", "arg", "conj",
  "det", "inv", "transpose", "cross", "dot", "norm", "trace", "unit", "to", "number", "factorial"]);
const ANSWER_NODES = new Set(["ConstantNode", "SymbolNode", "OperatorNode", "ParenthesisNode", "FunctionNode", "ArrayNode"]);

export const MAX_INPUT = 600;
// Only these names keep their built-in meaning. E, tau, phi and the rest are ordinary letters in engineering formulas.
const CONSTANTS = new Set(["pi", "e", "i", "Infinity", "NaN", "true", "false", "null"]);

const SUPER: Record<string, string> = { "⁰": "0", "¹": "1", "²": "2", "³": "3", "⁴": "4", "⁵": "5", "⁶": "6", "⁷": "7", "⁸": "8", "⁹": "9", "⁻": "-", "⁺": "+" };
const GREEK: Record<string, string> = { α: "alpha", β: "beta", γ: "gamma", δ: "delta", ε: "epsilon", ϵ: "epsilon", θ: "theta", λ: "lambda", μ: "mu", µ: "mu", ν: "nu", ρ: "rho", σ: "sigma", τ: "tau", φ: "phi", ϕ: "phi", ω: "omega", η: "eta", κ: "kappa", ψ: "psi", ξ: "xi", ζ: "zeta" };
/** Small tidy-ups for how people type maths; everything else is mathjs syntax. */
export function tidy(text: string): string {
  return text.replace(/[⁰¹²³⁴-⁹⁻⁺]+/g, run => `^(${[...run].map(c => SUPER[c]).join("")})`)
    .replace(/[α-ωϵϕµ]/g, c => (c === "π" ? c : GREEK[c] ? ` ${GREEK[c]} ` : c)).replace(/Ω/g, " ohm").replace(/°/g, " deg")
    .normalize("NFKC")
    .replace(/[−–—]/g, "-").replace(/[×·⋅]/g, "*").replace(/÷/g, "/").replace(/π/g, "pi").replace(/√\s*\(/g, "sqrt(").replace(/√\s*([\w.]+)/g, "sqrt($1)")
    .replace(/∞/g, "Infinity").replace(/≤/g, "<=").replace(/≥/g, ">=").replace(/\*\*/g, "^")
    .replace(/(\d+(?:\.\d+)?)\s*%/g, "($1/100)")
    .replace(/\bln\s*\(/g, "log(").replace(/\barc(sin|cos|tan)\b/g, "a$1")
    .replace(/\s+/g, " ").trim();
}
/** Read typed maths. `answer` marks a learner's answer, which may use only elementary functions and plain values. */
export function parse(text: string, known?: ReadonlySet<string>, answer = false): MathNode {
  const source = tidy(text);
  if (!source) throw new Error("Nothing to read yet.");
  if (source.length > MAX_INPUT) throw new Error("That is too long.");
  const isFn = (name: string | undefined) => !!name && (known?.has(name) || typeof (math as unknown as Record<string, unknown>)[name] === "function");
  type Fn = { type: string; fn?: { name?: string } | string; name?: string; args?: MathNode[]; value?: unknown };
  const fnName = (f: Fn) => (typeof f.fn === "string" ? f.fn : f.fn?.name);
  // x(x + 1) means x times (x + 1) unless x is a function, and in x(x + 1)^4 the power belongs to the bracket.
  type Op = { type: string; op?: string; args?: MathNode[] };
  const times = (left: MathNode, right: MathNode) => new math.OperatorNode("*", "multiply", [left, right], true);
  const split = (n: MathNode): [MathNode, MathNode] | null => {
    const f = n as unknown as Fn, o = n as unknown as Op;
    if (f.type === "FunctionNode") { const name = fnName(f); return name && !isFn(name) && f.args?.length === 1 ? [new math.SymbolNode(name), new math.ParenthesisNode(f.args[0]!)] : null; }
    if (o.type !== "OperatorNode" || o.op !== "^" || o.args?.length !== 2) return null;
    const base = split(o.args[0]!);
    return base && (o.args[0] as unknown as Fn).type === "FunctionNode" ? [base[0], new math.OperatorNode("^", "pow", [base[1], o.args[1]!])] : null;
  };
  const node = parseRaw(source).transform(n => { const own = split(n); return own ? times(own[0], own[1]) : n; });
  node.traverse((n, path, parent) => {
    const f = n as unknown as Fn;
    if (f.type === "FunctionAssignmentNode" || f.type === "AssignmentNode" || f.type === "BlockNode") throw new Error("Write an expression, not a definition.");
    if (f.type === "FunctionNode" && !isFn(fnName(f))) throw new Error(`Unknown function: ${fnName(f) ?? "?"}`);
    if ((f.type === "FunctionNode" && REFUSED.has(fnName(f) ?? "")) || (f.type === "SymbolNode" && REFUSED.has(f.name ?? ""))) throw new Error(`${fnName(f) ?? f.name} is not available here.`);
    if (!answer) return;
    if (!ANSWER_NODES.has(f.type)) throw new Error(f.type === "RangeNode" ? "A range (a:b) cannot be part of an answer." : "That is not a plain value or formula.");
    if (f.type === "ConstantNode" && typeof f.value !== "number") throw new Error("That is not a number.");
    if (f.type === "FunctionNode" && !known?.has(fnName(f) ?? "") && !ANSWER_FUNCTIONS.has(fnName(f) ?? "")) throw new Error(`${fnName(f)}() cannot be used in an answer.`);
    // A function name on its own (sin, sqrt) is not a value.
    if (f.type === "SymbolNode" && !(path === "fn" && (parent as { type?: string } | null)?.type === "FunctionNode") && !CONSTANTS.has(f.name ?? "") && typeof (math as unknown as Record<string, unknown>)[f.name ?? ""] === "function") throw new Error(`${f.name} needs something in brackets after it.`);
  });
  return node;
}
/** `letters`: single letters are variables (italic), not units; right for formulas, wrong for "5 m". */
export function tex(text: string, letters = false): string {
  const handler = (n: MathNode): string | undefined => {
    const s = n as unknown as { type: string; name?: string };
    return s.type === "SymbolNode" && /^[A-Za-z]$/.test(s.name ?? "") && !CONSTANTS.has(s.name!) ? ` ${s.name}` : undefined;
  };
  const one = (part: string) => parse(part).toTex({ parenthesis: "auto", ...(letters ? { handler } : {}) });
  const eq = splitEquation(text);
  return eq ? `${one(eq[0])} = ${one(eq[1])}` : one(text);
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
/** `absolute` left out: none, except a small floor when the expected value is exactly zero. */
export interface Tolerance { relative: number; absolute?: number; exact?: boolean }
const ZERO_FLOOR = 1e-10;
/** Is `a` (given) close enough to `b` (expected)? Infinity and NaN never match by being large. */
function within(a: number, b: number, t: Tolerance): boolean {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return a === b;
  // A whole-number key is matched exactly unless a tolerance was asked for: 1001 is not 1000.
  const relative = t.exact && Number.isInteger(b) && Math.abs(b) < 1e15 ? 1e-9 : t.relative;
  return Math.abs(a - b) <= Math.max(t.absolute ?? (b === 0 ? ZERO_FLOOR : 0), relative * Math.max(Math.abs(a), Math.abs(b)));
}
const isAngle = (v: Value) => { try { return isUnit(v) && v.equalBase(math.unit("rad")); } catch { return false; } };
const isValue = (v: Value) => typeof v === "number" || typeof v === "boolean" || isUnit(v) || isCollection(v) || (v as { isComplex?: boolean })?.isComplex === true || (v as { isBigNumber?: boolean })?.isBigNumber === true || (v as { isFraction?: boolean })?.isFraction === true;

/** Compare a given value with the expected one: numbers, complex numbers, quantities with units, vectors and matrices. */
export function sameValue(a: Value, b: Value, t: Tolerance): { same: boolean; note?: string } {
  if (!isValue(a) || !isValue(b)) return { same: false, note: "That is not a value." };
  // An angle is a plain number in radians: 90 deg is pi/2.
  if (isAngle(a) && !isUnit(b)) a = (a as { toNumber(u: string): number }).toNumber("rad");
  if (isAngle(b) && !isUnit(a)) b = (b as { toNumber(u: string): number }).toNumber("rad");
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
  if (typeof a === "number" && typeof b === "number") return { same: within(a, b, t) };
  const ma = magnitude(a), mb = magnitude(b);
  if (!Number.isFinite(ma) || !Number.isFinite(mb)) return { same: false };
  const diff = magnitude(math.subtract(a as never, b as never));
  if (!Number.isFinite(diff)) return { same: false };
  return { same: diff <= Math.max(t.absolute ?? (mb === 0 ? ZERO_FLOOR : 0), t.relative * Math.max(ma, mb)) };
}
/** A complex value that is not (nearly) on the real line. */
const offReal = (v: Value) => { const c = v as { isComplex?: boolean; re: number; im: number }; return c?.isComplex === true && Math.abs(c.im) > 1e-12 * Math.max(1, Math.abs(c.re)); };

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
  const t: Tolerance = { relative: 1e-7 };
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
    // Where only one side leaves the real line (log of a negative, a fractional power), the identity is not being tested.
    if (offReal(va) !== offReal(vb)) continue;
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
/** Roots of f on a grid that covers both ordinary sizes and very large or small ones. */
function wideRoots(f: (x: number) => number): number[] {
  const grid: number[] = [];
  for (let k = -200; k <= 200; k++) grid.push(k / 20 + 0.0137);
  for (let d = -12; d <= 12; d += 0.125) { const v = 10 ** d; if (v < 0.01 || v > 10) grid.push(v, -v); }
  grid.sort((a, b) => a - b);
  const found: number[] = [];
  let x0 = grid[0]!, y0 = f(x0);
  for (let k = 1; k < grid.length && found.length < 12; k++) {
    const x1 = grid[k]!, y1 = f(x1);
    if (Number.isFinite(y0) && Number.isFinite(y1) && y0 * y1 < 0) {
      let a = x0, b = x1, ya = y0;
      for (let n = 0; n < 100; n++) { const m = (a + b) / 2, ym = f(m); if (ya * ym <= 0) b = m; else { a = m; ya = ym; } }
      const r = (a + b) / 2, near = Math.max(Math.abs(f(a - (b - a) - 1e-9 * Math.max(1, Math.abs(a)))), Math.abs(y0), Math.abs(y1));
      if (Math.abs(f(r)) <= 1e-6 * near) found.push(r); // else a pole, not a root
    }
    x0 = x1; y0 = y1;
  }
  return found;
}
/** Do two equations (as residuals lhs - rhs) hold for the same values? Each is solved for one variable at
 * several settings of the others, and the other equation has to hold there too. */
function sameEquation(got: MathNode, want: MathNode, tolerance: number): { same: boolean; tested: number } {
  const names = variables(want), mine = variables(got);
  if (names.length !== mine.length || names.some(n => !mine.includes(n))) return { same: false, tested: 1 };
  const cg = got.compile(), cw = want.compile();
  const value = (code: EvalFunction, scope: Record<string, number>) => { try { const v = code.evaluate({ ...scope }); return typeof v === "number" ? v : NaN; } catch { return NaN; } };
  // g vanishes at a root r of the other equation when it is far smaller there than a little way off.
  const holds = (code: EvalFunction, scope: Record<string, number>, name: string, r: number) => {
    const at = (x: number) => Math.abs(value(code, { ...scope, [name]: x })), step = Math.max(Math.abs(r), 1e-6) * 1e-3;
    const here = at(r), off = Math.max(at(r + step), at(r - step));
    return Number.isFinite(here) && Number.isFinite(off) && off > 0 && here <= (tolerance / 1e-3) * off;
  };
  let tested = 0;
  for (const point of samples(names, names.length > 1 ? 8 : 1)) {
    for (const name of names) {
      const rw = wideRoots(x => value(cw, { ...point, [name]: x })), rg = wideRoots(x => value(cg, { ...point, [name]: x }));
      if (!rw.length && !rg.length) continue;
      for (const r of rw) { tested++; if (!holds(cg, point, name, r)) return { same: false, tested }; }
      for (const r of rg) { tested++; if (!holds(cw, point, name, r)) return { same: false, tested }; }
      break;
    }
  }
  return { same: tested >= (names.length > 1 ? 3 : 1), tested };
}

/** Grade one typed answer. Never throws for a bad learner answer; throws for a bad expected answer. */
export function check(spec: CheckSpec, answerText: string): CheckResult {
  const base = { answer: tidy(String(answerText)), expected: tidy(spec.expected) };
  const formula = spec.kind === "expression" || spec.kind === "equation";
  const t: Tolerance = { relative: spec.tolerance ?? (formula ? 1e-7 : 1e-3), ...(spec.absoluteTolerance !== undefined ? { absolute: spec.absoluteTolerance } : {}), exact: spec.tolerance === undefined && spec.absoluteTolerance === undefined };
  const unreadable = (error: unknown): CheckResult => ({ ...base, status: "unreadable", note: error instanceof Error ? error.message : String(error) });
  const verdict = (same: boolean, extra: Partial<CheckResult> = {}): CheckResult => ({ ...base, status: same ? "correct" : "incorrect", ...extra });
  if (base.answer.length > MAX_INPUT) return unreadable(new Error("That is too long."));
  const value = (text: string) => { const v = evaluate(parse(text, undefined, true)); if (!isValue(v)) throw new Error("That is not a value."); return v; };
  if (spec.kind === "number") {
    const expected = evaluate(parse(spec.expected));
    try {
      const eq = splitEquation(answerText);
      const node = parse(eq && /^\s*[A-Za-z_]\w*\s*$/.test(eq[0]) ? eq[1] : answerText, undefined, true);
      const free = variables(node).filter(n => { try { evaluate(parseRaw(n)); return false; } catch { return true; } });
      if (free.length) return verdict(false, { note: `The answer should be a value, but it still contains ${free.join(", ")}.` });
      const got = evaluate(node);
      if (!isValue(got)) return unreadable(new Error("That is not a value."));
      const r = sameValue(got, expected, t);
      return verdict(r.same, { ...(r.note ? { note: r.note } : {}), answerValue: format(got), expectedValue: format(expected) });
    } catch (error) { return unreadable(error); }
  }
  if (spec.kind === "list") {
    const want = splitList(spec.expected).map(p => evaluate(parse(p)));
    try {
      const got = splitList(answerText).map(value);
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
    } catch (error) { return unreadable(error); }
  }
  if (spec.kind === "equation") {
    const want = splitEquation(spec.expected);
    if (!want) throw new Error("The expected answer of an equation question must contain one equals sign.");
    parse(want[0]); parse(want[1]);
    const wantNode = parseRaw(`(${want[0]}) - (${want[1]})`);
    const eq = splitEquation(answerText);
    if (!eq) return verdict(false, { note: "An equation with one equals sign was expected." });
    try {
      parse(eq[0], undefined, true); parse(eq[1], undefined, true);
      const gotNode = parseRaw(`(${eq[0]}) - (${eq[1]})`);
      const solved = sameEquation(gotNode, wantNode, Math.max(spec.tolerance ?? 1e-6, 1e-9));
      // Nothing to solve for (an identity, or no real solution in reach): fall back to comparing the two sides' difference.
      return verdict(solved.tested ? solved.same : equivalent(gotNode, wantNode, "constant-ratio").same);
    } catch (error) { return unreadable(error); }
  }
  const wantNode = parse(splitEquation(spec.expected)?.[1] ?? spec.expected);
  try {
    const eq = splitEquation(answerText);
    const gotNode = parse(eq && /^\s*[A-Za-z_]\w*(\([^)]*\))?\s*$/.test(eq[0]) ? eq[1] : answerText, undefined, true);
    const extra = variables(gotNode).filter(n => !variables(wantNode).includes(n));
    const r = equivalent(gotNode, wantNode, spec.anyConstant ? "constant-difference" : "equal");
    if (!r.tested) return unreadable(new Error("That could not be worked out as a number anywhere."));
    // With "+ C" allowed, the learner's own constant is one more free symbol. It is a constant of integration
    // only if, whatever value it takes, the answer still differs from the key by a constant.
    if (!r.same && spec.anyConstant && extra.length === 1) {
      const runs = [0.7, 3.3, -1.9].map(c => equivalent(gotNode, wantNode, "constant-difference", { [extra[0]!]: c }));
      if (runs.every(run => run.same || !run.tested) && runs.filter(run => run.same).length >= 2) return verdict(true);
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
/** Adaptive Simpson over 32 uneven panels, with a limit on the work. Throws where the function has no finite value. */
export function integrate(f: (x: number) => number, a: number, b: number, eps = 1e-10): number {
  if (!Number.isFinite(a) || !Number.isFinite(b)) throw new Error("integrate needs finite limits.");
  let calls = 0;
  const g = (x: number) => {
    if (++calls > 400000) throw new Error("The integral did not settle (the function may have a pole or oscillate too fast in this range).");
    const y = f(x);
    if (!Number.isFinite(y)) throw new Error(`The function has no finite real value at ${Number(x.toPrecision(6))}; the integral may be improper. Move the limit slightly or split the range.`);
    return y;
  };
  const simpson = (fa: number, fm: number, fb: number, h: number) => (h / 6) * (fa + 4 * fm + fb);
  const step = (a: number, b: number, fa: number, fm: number, fb: number, whole: number, eps: number, depth: number): number => {
    const m = (a + b) / 2, lm = (a + m) / 2, rm = (m + b) / 2, flm = g(lm), frm = g(rm);
    const left = simpson(fa, flm, fm, m - a), right = simpson(fm, frm, fb, b - m), delta = left + right - whole;
    if (Math.abs(delta) <= 15 * eps) return left + right + delta / 15;
    if (depth <= 0) { if (Math.abs(delta) > 1e-6 * Math.max(1, Math.abs(left + right))) throw new Error(`The integral does not settle near ${Number(m.toPrecision(6))}: the function may have a pole there.`); return left + right + delta / 15; }
    return step(a, m, fa, flm, fm, left, eps / 2, depth - 1) + step(m, b, fm, frm, fb, right, eps / 2, depth - 1);
  };
  // Uneven panels, so a periodic function is not sampled only where it happens to vanish.
  const edges = Array.from({ length: 33 }, (_, k) => a + (b - a) * (k === 0 ? 0 : k === 32 ? 1 : (k + 0.37 * Math.sin(k * 1.7)) / 32));
  let total = 0;
  for (let k = 0; k < 32; k++) {
    const lo = edges[k]!, hi = edges[k + 1]!, fa = g(lo), fb = g(hi), fm = g((lo + hi) / 2);
    total += step(lo, hi, fa, fm, fb, simpson(fa, fm, fb, hi - lo), eps / 32, 24);
  }
  return total;
}
/** Every sign change on a grid, refined by bisection, plus roots where the curve only touches zero. */
export function roots(f: (x: number) => number, from: number, to: number, steps = 2000): number[] {
  const found: number[] = [];
  const add = (x: number) => { if (found.length < 60 && !found.some(r => Math.abs(r - x) <= 1e-7 * Math.max(1, Math.abs(x)))) found.push(x); };
  const h = (to - from) / steps;
  let x0 = from, y0 = f(x0), back = NaN, zeros = 0;
  for (let k = 1; k <= steps; k++) {
    const x1 = from + h * k, y1 = f(x1);
    if (y0 === 0) { add(x0); zeros++; }
    else if (Number.isFinite(y0) && Number.isFinite(y1) && y0 * y1 < 0) {
      let a = x0, b = x1, ya = y0;
      for (let n = 0; n < 80; n++) { const m = (a + b) / 2, ym = f(m); if (ya * ym <= 0) b = m; else { a = m; ya = ym; } }
      const r = (a + b) / 2;
      // A sign change across a pole is not a root.
      if (Math.abs(f(r)) < 1e-6 * Math.max(1, Math.abs(y0), Math.abs(y1))) add(r);
    } else if (Number.isFinite(back) && Number.isFinite(y1) && back * y0 > 0 && y0 * y1 > 0 && Math.abs(y0) < Math.abs(back) && Math.abs(y0) <= Math.abs(y1)) {
      // The curve comes towards zero here without crossing at a grid point: find its turning point. Below zero there,
      // two roots fit between grid points; touching zero, it is a double root.
      const lo = x0 - h, side = Math.sign(y0), g = (x: number) => side * f(x);
      let p = lo, q = x1;
      for (let n = 0; n < 80; n++) { const u = p + (q - p) / 3, v = q - (q - p) / 3; if (g(u) < g(v)) q = v; else p = u; }
      const m = (p + q) / 2, gm = g(m), scale = Math.max(Math.abs(back), Math.abs(y1));
      if (Math.abs(gm) <= 1e-9 * scale) add(m);
      else if (gm < 0) for (const [from2, to2] of [[lo, m], [m, x1]] as const) {
        let a = from2, b = to2, ya = f(a);
        for (let n = 0; n < 80; n++) { const mid = (a + b) / 2, y = f(mid); if (ya * y <= 0) b = mid; else { a = mid; ya = y; } }
        add((a + b) / 2);
      }
    }
    back = y0; x0 = x1; y0 = y1;
  }
  if (y0 === 0) { add(x0); zeros++; }
  if (zeros > 20) throw new Error("The expression is zero over whole stretches of this range, so it has no separate roots.");
  return found.sort((a, b) => a - b);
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
    case "expand": {
      const node = parse(o.expression);
      // rationalize takes minutes on high powers; the agent can check its own expansion with compare instead.
      node.traverse(n => { const p = n as unknown as { type: string; op?: string; args?: MathNode[] }; if (p.type === "OperatorNode" && p.op === "^") { let e = NaN; try { e = Number(evaluate(p.args![1]!, scope)); } catch { /* symbolic power */ } if (!(Math.abs(e) <= 5)) throw new Error("expand handles whole-number powers up to 5. Expand by hand and confirm with compare."); } });
      return rationalizeRaw(node, scope).toString();
    }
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
      return found.length ? `${variable} ≈ ${found.map(r => format(r, 10)).join(", ")} (real roots found in [${from}, ${to}]${found.length >= 60 ? "; only the first 60 are listed" : ""})` : `No real root found in [${from}, ${to}] (searched in steps of ${format((to - from) / 2000, 3)}; narrow the range if roots may lie closer together).`;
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
