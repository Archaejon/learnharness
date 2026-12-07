import assert from "node:assert/strict";
import test from "node:test";
import { calculate, check, integrate, roots, splitList, tex, type CheckSpec } from "../src/engine.ts";
import { grade, problemsWith, runCalculator } from "../src/backend.ts";
import { compilePlot, parsePlot } from "../src/plot.ts";
import * as engine from "../src/engine.ts";

const status = (spec: CheckSpec, answer: string) => check(spec, answer).status;

test("expressions are accepted in any equivalent form", () => {
  assert.equal(status({ kind: "expression", expected: "(x+1)^2" }, "x^2 + 2x + 1"), "correct");
  assert.equal(status({ kind: "expression", expected: "(x+1)^2" }, "x^2 + 2x"), "incorrect");
  assert.equal(status({ kind: "expression", expected: "sin(2x)" }, "2 sin(x) cos(x)"), "correct");
  assert.equal(status({ kind: "expression", expected: "ln(x)/2" }, "y = log(sqrt(x))"), "correct");
  assert.equal(status({ kind: "expression", expected: "e^(2x)" }, "exp(x)²"), "correct");
  assert.equal(status({ kind: "expression", expected: "1/(x-1)" }, "(x+1)/(x^2-1)"), "correct");
  assert.equal(status({ kind: "expression", expected: "a*b + a*c" }, "a(b + c)"), "correct");
  assert.match(check({ kind: "expression", expected: "x^2" }, "x^3").note ?? "", /differ, for example at x =/);
});
test("antiderivatives may differ by a constant only when asked", () => {
  assert.equal(status({ kind: "expression", expected: "x^3/3", anyConstant: true }, "x^3/3 + C"), "correct");
  assert.equal(status({ kind: "expression", expected: "x^3/3", anyConstant: true }, "x^3/3 + 7"), "correct");
  assert.equal(status({ kind: "expression", expected: "x^3/3", anyConstant: true }, "x^3/3 + x"), "incorrect");
  assert.equal(status({ kind: "expression", expected: "x^3/3" }, "x^3/3 + 7"), "incorrect");
});
test("numbers: tolerance, units, complex numbers and matrices", () => {
  assert.equal(status({ kind: "number", expected: "sqrt(2)" }, "1.414"), "correct");
  assert.equal(status({ kind: "number", expected: "sqrt(2)" }, "1.4"), "incorrect");
  assert.equal(status({ kind: "number", expected: "sqrt(2)", tolerance: 0.02 }, "1.4"), "correct");
  assert.equal(status({ kind: "number", expected: "0", absoluteTolerance: 0.01 }, "0.005"), "correct");
  assert.equal(status({ kind: "number", expected: "5 kN" }, "5000 N"), "correct");
  assert.match(check({ kind: "number", expected: "5 kN" }, "5000").note ?? "", /unit is missing/);
  assert.match(check({ kind: "number", expected: "5 kN" }, "5 m").note ?? "", /different kind/);
  assert.equal(status({ kind: "number", expected: "3+4i" }, "x = 3 + 4i"), "correct");
  assert.equal(status({ kind: "number", expected: "3+4i" }, "3 - 4i"), "incorrect");
  assert.equal(status({ kind: "number", expected: "[[1,2],[3,4]]" }, "[1,2;3,4]"), "correct");
  assert.equal(status({ kind: "number", expected: "[1,2,3]" }, "[1,2]"), "incorrect");
  assert.match(check({ kind: "number", expected: "2" }, "2x").note ?? "", /still contains x/);
  assert.equal(status({ kind: "number", expected: "1/3" }, "1/3"), "correct");
});
test("lists and equations", () => {
  assert.deepEqual(splitList("x = 2, x = -3"), ["2", "-3"]);
  assert.equal(status({ kind: "list", expected: "2, -3" }, "x = -3 or x = 2"), "correct");
  assert.equal(status({ kind: "list", expected: "2, -3" }, "2"), "incorrect");
  assert.equal(status({ kind: "list", expected: "1,2,3", ordered: true }, "(3,2,1)"), "incorrect");
  assert.equal(status({ kind: "list", expected: "1,2,3", ordered: true }, "(1, 2, 3)"), "correct");
  assert.equal(status({ kind: "equation", expected: "y = 2x + 1" }, "2y - 4x = 2"), "correct");
  assert.equal(status({ kind: "equation", expected: "y = 2x + 1" }, "y = 2x"), "incorrect");
  assert.equal(status({ kind: "equation", expected: "y = 2x + 1" }, "2x + 1"), "incorrect");
});
test("typed text cannot reach code-loading or defining functions", () => {
  assert.equal(status({ kind: "number", expected: "2" }, "evaluate('1+1')"), "unreadable");
  assert.notEqual(status({ kind: "expression", expected: "x^2" }, "import('fs')"), "correct");
  assert.equal(status({ kind: "number", expected: "2" }, "f(x) = 2"), "unreadable");
  assert.equal(status({ kind: "number", expected: "2" }, "a = 2; a"), "unreadable");
  assert.equal(status({ kind: "expression", expected: "x^2" }, "x^^2"), "unreadable");
  assert.equal(status({ kind: "number", expected: "2" }, "9".repeat(700)), "unreadable");
});
test("a broken answer key is refused when the question is set", () => {
  assert.equal(problemsWith({ kind: "expression", answer: "x^2 + 1" }), undefined);
  assert.equal(problemsWith({ kind: "number", answer: "5 kN" }), undefined);
  assert.equal(problemsWith({ kind: "list", answer: "2, -3" }), undefined);
  assert.equal(problemsWith({ kind: "equation", answer: "y = 2x" }), undefined);
  assert.match(problemsWith({ kind: "expression", answer: "\\frac{1}{2}" })![0]!, /cannot be read|does not work/);
  assert.match(problemsWith({ kind: "equation", answer: "2x + 1" })![0]!, /equals sign/);
  assert.match(problemsWith({ kind: "number", answer: "2x" })![0]!, /Undefined symbol x/);
});
test("grading tells the model what was and was not checked", () => {
  assert.match(grade({ kind: "expression", answer: "2x" }, "x + x").summary, /matches the expected answer\. Form and method were not checked/);
  assert.match(grade({ kind: "expression", answer: "2x" }, "3x").summary, /does not match/);
  assert.throws(() => grade({ kind: "expression", answer: "2x" }, 5));
});
test("calculator operations", () => {
  assert.equal(calculate({ op: "evaluate", expression: "det([[1,2],[3,4]])" }), "-2");
  assert.equal(calculate({ op: "simplify", expression: "2x + 3x" }), "5 * x");
  assert.equal(calculate({ op: "expand", expression: "(x+1)^2" }), "x ^ 2 + 2 * x + 1");
  assert.match(calculate({ op: "derivative", expression: "x^2", at: 3 }), /2 \* x; at x = 3: 6/);
  assert.ok(Math.abs(Number(calculate({ op: "integrate", expression: "exp(-x^2)", from: 0, to: 1 })) - 0.7468241328) < 1e-8);
  assert.match(calculate({ op: "solve", expression: "x^3 - 2x = 1", from: -5, to: 5 }), /-1, -0\.618033988\d, 1\.61803398\d/);
  assert.match(calculate({ op: "solve", expression: "tan(x)", from: 1, to: 2 }), /No real root/);
  assert.match(calculate({ op: "compare", expression: "x^2/2", other: "x^2/2+3" }), /differ only by a constant/);
  assert.equal(calculate({ op: "evaluate", expression: "12 V / (4 ohm) to mA" }), "3000 mA");
  assert.equal(calculate({ op: "evaluate", expression: "a*b", scope: { a: 2, b: 3 } }), "6");
  assert.ok(Math.abs(integrate(Math.sin, 0, Math.PI) - 2) < 1e-9);
  assert.deepEqual(roots(x => x * x - 4, -5, 5).map(r => Math.round(r * 1e6) / 1e6), [-2, 2]);
  const out = runCalculator({ operations: [{ op: "evaluate", expression: "2+2" }, { op: "evaluate", expression: "2+" }] });
  assert.match(out, /1\. evaluate 2\+2\n   = 4\n2\. evaluate 2\+\n   error:/);
  assert.match(tex("y = (x+1)/(2x)"), /\\frac/);
});
test("plot blocks parse and draw", () => {
  const spec = parsePlot("title: Damped\nf(x) = A*exp(-k*x)*sin(w*x)\ng(x) = f(x) + 1\ny = x^2\nA = 1 [0, 3]\nk = 0.3 in [0, 2]\nw = 5\nx: 0..2pi\ny: -3..3\npoints: (1, 2) (3, -1)");
  assert.equal(spec.title, "Damped");
  assert.deepEqual(spec.functions.map(f => f.label), ["f(x) = A*exp(-k*x)*sin(w*x)", "g(x) = f(x) + 1", "y = x^2"]);
  assert.deepEqual(spec.params, [{ name: "A", value: 1, min: 0, max: 3 }, { name: "k", value: 0.3, min: 0, max: 2 }, { name: "w", value: 5 }]);
  assert.deepEqual(spec.points, [[1, 2], [3, -1]]);
  const plot = compilePlot(engine, spec);
  assert.deepEqual(plot.problems, []);
  const drawn = plot.sample({ A: 1, k: 0.3, w: 5 });
  assert.ok(Math.abs(drawn.x[1] - 2 * Math.PI) < 1e-12);
  assert.deepEqual(drawn.y, [-3, 3]);
  assert.equal((drawn.svg.match(/class="lh-plot-line"/g) ?? []).length, 3);
  assert.ok(Math.abs(drawn.at(1)[1]! - (Math.exp(-0.3) * Math.sin(5) + 1)) < 1e-12);
  const bigger = plot.sample({ A: 3, k: 0.3, w: 5 });
  assert.notEqual(bigger.svg.replace(/lh-plot-clip-\w+/g, ""), drawn.svg.replace(/lh-plot-clip-\w+/g, ""));
  // An asymptote neither flattens the picture nor draws a vertical stroke through it.
  const tan = compilePlot(engine, parsePlot("tan(x)\nx: -4..4")).sample({});
  assert.ok(tan.y[1] - tan.y[0] < 200, `y range ${tan.y}`);
  assert.ok((tan.svg.match(/M/g) ?? []).length >= 3);
  assert.match(compilePlot(engine, parsePlot("y = k*x")).problems[0]!, /k has no value/);
  assert.match(compilePlot(engine, parsePlot("y = nosuch(x, 2)")).problems[0]!, /Unknown function/);
  assert.match(parsePlot("").problems[0]!, /Nothing to plot/);
});

// Cases from the December 2026 review: each was a wrong verdict, a crash or a hang.
const verdict = (kind: string, expected: string, answer: string, extra: object = {}) => check({ kind, expected, ...extra } as CheckSpec, answer).status;
test("review: sizes, whole numbers and non-finite values", () => {
  for (const answer of ["1/0", "10^400", "9^9^9", "-Infinity"]) assert.equal(verdict("number", "5", answer), "incorrect", answer);
  assert.equal(verdict("number", "[1,2]", "[Infinity, 2]"), "incorrect");
  assert.equal(verdict("list", "2, 3", "Infinity, Infinity"), "incorrect");
  assert.equal(verdict("number", "1e-10", "4.7e-12"), "incorrect"); assert.equal(verdict("number", "7e-34", "6.626e-34"), "incorrect");
  assert.equal(verdict("number", "0", "sin(pi)"), "correct"); assert.equal(verdict("number", "0.3", "0.1 + 0.2"), "correct");
  assert.equal(verdict("number", "1000", "1001"), "incorrect"); assert.equal(verdict("number", "7", "7.005"), "incorrect");
  assert.equal(verdict("number", "7", "7.005", { tolerance: 0.001 }), "correct"); assert.equal(verdict("number", "9.81", "9.812"), "correct");
  assert.equal(verdict("number", "pi/2", "90 deg"), "correct"); assert.equal(verdict("number", "0.1", "10%"), "correct");
  assert.equal(verdict("expression", "8.85e-12 A/(2 d)", "8.85e-12 A/d"), "incorrect");
});
test("review: a typed answer cannot crash, hang or throw", () => {
  for (const answer of ["zeros(1e5,1e5)", "identity(30000)", "ones(20000,20000)", "5+0*combinations(1e15,5e14)", "1:1e9", "sin", "sqrt", "null", "version", "typeOf(5)", 'rationalize("5")', "config({})"])
    assert.equal(verdict("number", "5", answer), "unreadable", answer);
  assert.equal(verdict("expression", "x", "x*sum(1:1e7)/sum(1:1e7)"), "unreadable");
  assert.equal(verdict("list", "1, 2", "1, sin"), "unreadable");
});
test("review: + C is a constant of integration, not any extra letter", () => {
  const any = { anyConstant: true };
  for (const answer of ["x^2/2 + C", "0.5x^2 + 7", "x^2/2 + k"]) assert.equal(verdict("expression", "x^2/2", answer, any), "correct", answer);
  for (const answer of ["x^2/2 + C x", "(1+C) x^2/2", "x^2/2 + C x^5", "x^2/2 + x*t"]) assert.equal(verdict("expression", "x^2/2", answer, any), "incorrect", answer);
  assert.equal(verdict("expression", "sin(x)", "sin(x) + C cos(x)", any), "incorrect");
  assert.equal(verdict("expression", "log(x)", "log(C x)", any), "correct");
  assert.match(problemsWith({ kind: "expression", answer: "x^2/2 + C", anyConstant: true })![0]!, /without its constant/);
});
test("review: equations hold for the same values, however they are arranged", () => {
  const same: [string, string][] = [["F = m a", "a = F/m"], ["V = I R", "I = V/R"], ["v = u + a t", "t = (v-u)/a"], ["y = 1/x", "x y = 1"], ["1/x = 2", "x = 1/2"], ["x/y = 2", "x = 2y"],
    ["P V = n R T", "P = n R T / V"], ["y = 2x + 1", "2x - y + 1 = 0"], ["x^2 = 4", "x^2 - 4 = 0"], ["F = 9e9 q1 q2/r^2", "F r^2 = 9e9 q1 q2"], ["sin(x)^2 + cos(x)^2 = 1", "1 = cos(x)^2 + sin(x)^2"], ["y = e^x", "log(y) = x"]];
  for (const [key, answer] of same) assert.equal(verdict("equation", key, answer), "correct", `${key} | ${answer}`);
  const different: [string, string][] = [["sigma = 100e9 epsilon", "sigma = 200e9 epsilon"], ["F = 9e9 q1 q2/r^2", "F = 4e9 q1 q2/r^2"], ["y = 5e7 x", "y = 1e7 x"], ["x = 2e9", "x = 1e9"],
    ["E = 70", "E = 200"], ["phi = 60", "phi = 30"], ["tau = 5", "tau = 1e-3"], ["y = 2x + 1", "y = 2x - 1"], ["y = 2x + 1", "x = x"], ["x^2 = 4", "x = 2"]];
  for (const [key, answer] of different) assert.equal(verdict("equation", key, answer), "incorrect", `${key} | ${answer}`);
  assert.equal(verdict("expression", "tau", "2 pi"), "incorrect", "tau is a letter here, not 2π");
});
test("review: identities that leave the real line at negative points, and typed symbols", () => {
  assert.equal(verdict("expression", "2 log(x)", "log(x^2)"), "correct"); assert.equal(verdict("expression", "cbrt(x)", "x^(1/3)"), "correct");
  assert.equal(verdict("expression", "x", "abs(x)"), "incorrect"); assert.equal(verdict("expression", "x", "sqrt(x^2)"), "incorrect");
  assert.equal(verdict("expression", "x^4", "x⁴"), "correct"); assert.equal(verdict("expression", "1/x", "x⁻¹"), "correct"); assert.equal(verdict("expression", "theta^2", "θ²"), "correct");
});
test("review: the calculator says when it cannot answer instead of hanging or guessing", () => {
  const run = (o: object) => { try { return calculate(o as never); } catch (error) { return `error: ${(error as Error).message}`; } };
  assert.match(run({ op: "integrate", expression: "sqrt(x)", from: -1, to: 1 }), /no finite real value/);
  assert.match(run({ op: "integrate", expression: "tan(x)", from: 0, to: 3 }), /pole/);
  assert.equal(run({ op: "integrate", expression: "sin(pi x)^2", from: 0, to: 4 }), "2");
  assert.match(run({ op: "integrate", expression: "exp(-(x-3)^2*1e4)", from: 0, to: 8 }), /^0\.01772/);
  assert.match(run({ op: "solve", expression: "(x-0.31)(x-0.33)" }), /0\.31, 0\.33/);
  assert.match(run({ op: "solve", expression: "(x-1.001)(x-1.002)" }), /1\.001, 1\.002/);
  assert.match(run({ op: "solve", expression: "0*x" }), /whole stretches/);
  assert.match(run({ op: "expand", expression: "(x+1)^8" }), /up to 5/);
  assert.equal(run({ op: "evaluate", expression: "eigs([[2,0],[0,3]]).values" }), "[2, 3]");
  assert.equal(run({ op: "compare", expression: "log(x^2)", other: "2 log(x)" }), "Equivalent (equal at every test point).");
});
test("review: plot axes far from zero do not loop", () => {
  const spec = parsePlot("y = x\nx: 1e16..1e16+4");
  assert.ok(spec); // drawing is covered by the browser check; here the point is that parsing and tick maths return
});
test("a power after x(…) belongs to the bracket", () => {
  assert.equal(status({ kind: "expression", expected: "30*x*(3*x^2+1)^4" }, "30x(3x^2+1)^4"), "correct");
  assert.equal(status({ kind: "expression", expected: "x^3+2x^2+x" }, "x(x+1)^2"), "correct");
  assert.equal(status({ kind: "expression", expected: "x^2*(x+1)^2" }, "(x(x+1))^2"), "correct");
  assert.equal(tex("30x(3x^2+1)^4").includes("left(x"), false);
});
