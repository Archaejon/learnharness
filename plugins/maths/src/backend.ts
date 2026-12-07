import type { PluginBackendContext } from "learnharness-plugin-api";
import { calculatorParameters, definition, instructions, problemDefinition, readPayload, specOf, TOOL_NAME } from "./contract.ts";
import { calculate, check, type CheckResult, type Operation } from "./engine.ts";

/** The expected answer must itself pass the check, so a broken key is caught when the question is set. */
export function problemsWith(payload: unknown): string[] | undefined {
  try {
    const p = readPayload(payload);
    if (p.anyConstant && /(^|[^A-Za-z_\d])[Cc]([^A-Za-z_\d(]|$)/.test(p.answer)) return [`With anyConstant, write the expected answer without its constant of integration ("${p.answer}" contains C).`];
    const r = check(specOf(p), p.answer);
    return r.status === "correct" ? undefined : [`The expected answer "${p.answer}" does not work as a ${p.kind} answer${r.note ? `: ${r.note}` : ""}. Rewrite it in plain-text maths.`];
  } catch (error) { return [`The expected answer cannot be read: ${error instanceof Error ? error.message : String(error)}`]; }
}
export function grade(payload: unknown, answer: unknown): CheckResult & { summary: string } {
  if (typeof answer !== "string") throw new Error("Maths answers must be text.");
  const r = check(specOf(readPayload(payload)), answer);
  const summary = r.status === "correct" ? "Automatic check: matches the expected answer. Form and method were not checked."
    : r.status === "incorrect" ? `Automatic check: does not match the expected answer${r.note ? ` (${r.note})` : ""}.`
    : `Automatic check: the answer could not be read as maths (${r.note ?? "syntax"}). Judge it yourself.`;
  return { ...r, summary };
}
export function runCalculator(input: unknown): string {
  const operations = (input as { operations?: Operation[] })?.operations;
  if (!Array.isArray(operations) || !operations.length) throw new Error("operations is required.");
  return operations.slice(0, 12).map((o, i) => {
    const head = `${i + 1}. ${o.op} ${o.expression}${o.other ? ` ⟷ ${o.other}` : ""}`;
    try { return `${head}\n   = ${calculate(o).replace(/\n/g, "\n     ")}`; }
    catch (error) { return `${head}\n   error: ${error instanceof Error ? error.message : String(error)}`; }
  }).join("\n");
}

export function activate(ctx: PluginBackendContext): () => void {
  const undo = [
    ctx.registerQuestionType({ ...definition, validateQuestion: c => problemsWith(c.input.payload), gradeAnswer: c => ({ ...grade(c.input.payload, c.answer) }) }),
    ctx.registerProblemType({ ...problemDefinition, validateProblem: c => problemsWith(c.input.payload), processSubmission: c => ({ ...grade(c.input.payload, c.submission) }) }),
    ctx.registerInstructions({ agents: ["prober", "teacher", "practice"], text: instructions }),
    ctx.registerTools({
      agents: ["prober", "teacher", "practice"],
      create: () => [{
        name: TOOL_NAME, label: "Calculate",
        description: "Calculator and algebra system: evaluate, simplify, expand, differentiate, integrate numerically, find roots, compare two expressions, tabulate. Several operations per call. Plain-text maths such as 3x^2 + sqrt(x); not LaTeX.",
        parameters: calculatorParameters,
        execute: async (_id: string, input: unknown, signal?: AbortSignal) => {
          if (signal?.aborted || ctx.signal.aborted) throw new Error("Calculation cancelled");
          const text = runCalculator(input);
          return { content: [{ type: "text" as const, text }], details: text };
        },
      } as never],
    }),
  ];
  return () => undo.reverse().forEach(remove => remove());
}
