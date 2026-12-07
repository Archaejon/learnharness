import type { PluginProblemTypeDefinition, PluginQuestionTypeDefinition } from "learnharness-plugin-api";
import type { CheckSpec, Kind } from "./engine.ts";

export const TYPE_ID = "maths";
export const TOOL_NAME = "maths_calculate";
export type MathsPayload = { kind: Kind; answer: string; tolerance?: number; absoluteTolerance?: number; anyConstant?: boolean; ordered?: boolean; hint?: string };
export type MathsQuestionPayload = MathsPayload & { modelSolution: string };
export const specOf = (p: MathsPayload): CheckSpec => ({
  kind: p.kind, expected: p.answer,
  ...(p.tolerance !== undefined ? { tolerance: p.tolerance } : {}), ...(p.absoluteTolerance !== undefined ? { absoluteTolerance: p.absoluteTolerance } : {}),
  ...(p.anyConstant ? { anyConstant: true } : {}), ...(p.ordered ? { ordered: true } : {}),
});
export function readPayload(value: unknown): MathsPayload {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("Maths question is unavailable.");
  const p = value as Record<string, unknown>;
  if (typeof p.answer !== "string" || !["number", "expression", "equation", "list"].includes(p.kind as string)) throw new Error("Maths question is invalid.");
  return p as unknown as MathsPayload;
}

const syntax = "Write maths as plain text: 3x^2 + sqrt(x), sin(2x), e^(-t), pi, 1/(x+1), log(x) for the natural log and log10(x), complex numbers as 3 + 4i, vectors and matrices as [1, 2, 3] and [[1, 2], [3, 4]], quantities with units as 5 kN or 12 m/s. Do not use LaTeX in these fields.";
const kinds = "kind says how the learner's typed answer is compared with answer: \"number\" for a value (also complex numbers, vectors, matrices and quantities with units; 5000 N matches 5 kN) within tolerance; \"expression\" for a formula, accepted in any equivalent form (set anyConstant for an indefinite integral, so any + C is accepted); \"equation\" for an equation such as y = 2x + 1, accepted in any rearrangement; \"list\" for several values such as the roots 2, -3, in any order unless ordered is set.";
const properties = {
  kind: { type: "string", enum: ["number", "expression", "equation", "list"], description: kinds },
  answer: { type: "string", pattern: "\\S", description: `The correct answer. ${syntax}` },
  tolerance: { type: "number", exclusiveMinimum: 0, maximum: 0.5, description: "Relative tolerance for number and list answers. Default 0.001 (0.1%), except that a whole-number answer (12, 1000 N) is matched exactly. Set about 0.005 when you ask for 3 significant figures, and always set one when a whole-number answer is a rounded value." },
  absoluteTolerance: { type: "number", exclusiveMinimum: 0, description: "Absolute tolerance, for answers at or near zero. Without it very small values (1.6e-19) are compared by relative tolerance only." },
  anyConstant: { type: "boolean", description: "expression only: accept answers that differ from answer by a constant. Write answer without the + C." },
  ordered: { type: "boolean", description: "list only: the order matters, as for coordinates." },
  hint: { type: "string", description: "Optional short line shown under the answer box about the form wanted, such as \"in kN, to 3 significant figures\". Must not give the answer away." },
} as const;
const modelSolution = { type: "string", pattern: "\\S", description: "Required worked solution in Markdown with LaTeX maths, written with the question. Shown to the learner only after they answer." } as const;

export const definition = {
  id: TYPE_ID, label: "Maths question", contractVersion: 1, showThinking: true,
  questionSchema: { type: "object", properties: { ...properties, modelSolution }, required: ["kind", "answer", "modelSolution"], additionalProperties: false },
  answerSchema: { type: "string", pattern: "\\S", maxLength: 600 },
  teach: {
    toolName: "maths_question",
    description: `Ask a question whose answer is typed maths and is checked automatically. The learner gets a maths input box with a live rendered preview. ${kinds} ${syntax} After the learner answers you receive what they typed, their working (thinking) and the check result. The check compares values only: it cannot see the method and does not judge whether the form is simplified, so read the working yourself.`,
  },
  probe: {
    toolName: "maths_question",
    description: `Ask a diagnostic question whose answer is typed maths and is checked automatically. ${kinds} ${syntax} You receive what the learner typed and the check result.`,
  },
} satisfies PluginQuestionTypeDefinition;

export const problemDefinition = {
  id: TYPE_ID, label: "Maths problem", contractVersion: 1,
  tool: {
    toolName: "maths_problem",
    description: `Pose a practice problem whose answer is typed maths and is checked automatically on every submission. Put the checking details in payload and the worked solution in the host's modelSolution field. ${kinds} ${syntax} Each submission returns a check result, not a final assessment; allow revisions and use conclude to assess and close the problem.`,
  },
  problemSchema: { type: "object", properties, required: ["kind", "answer"], additionalProperties: false },
  submissionSchema: definition.answerSchema,
} satisfies PluginProblemTypeDefinition;

export const calculatorParameters = {
  type: "object", additionalProperties: false, required: ["operations"], properties: {
    operations: { type: "array", minItems: 1, maxItems: 12, items: { type: "object", additionalProperties: false, required: ["op", "expression"], properties: {
      op: { type: "string", enum: ["evaluate", "simplify", "expand", "derivative", "integrate", "solve", "compare", "table"], description: "evaluate: work out a value (arithmetic, complex numbers, matrices with det/inv/transpose/eigs/lusolve, units with 'to'). simplify / expand: algebra. derivative: symbolic, with respect to variable, optionally evaluated at a point. integrate: numeric definite integral from..to. solve: real roots of expression = 0, or of an equation, for variable in from..to (default -100..100). compare: is expression equivalent to other. table: eleven values from..to." },
      expression: { type: "string", pattern: "\\S", maxLength: 600 },
      variable: { type: "string", description: "Default x." },
      from: { type: "number" }, to: { type: "number" }, at: { type: "number" },
      other: { type: "string", description: "compare only: the second expression." },
      scope: { type: "object", additionalProperties: { type: "number" }, description: "Optional values for symbols, such as {\"R\": 220, \"C\": 0.000001}." },
    } } },
  },
} as const;

export const instructions = [
  "Maths tools are available.",
  `• ${TOOL_NAME}: a calculator and algebra system. Use it instead of mental arithmetic for any number, derivative, root, matrix result or unit conversion you state, to check an expected answer before you set it, and to check a learner's free-text algebra (compare). It has no symbolic integration: differentiate your candidate antiderivative and compare it with the integrand.`,
  "• maths_question (lessons and assessments) / maths_problem (practice): when the answer to a question is a number, formula, equation or set of values, ask it with this tool rather than as free text, so the learner types maths with a live preview and the answer is checked exactly.",
  "• A fenced ```plot block draws function graphs the learner can explore. One line per item: `title: Damped oscillation`, functions as `f(x) = A*exp(-k*x)*sin(w*x)` or `y = x^2`, sliders as `A = 1 [0, 3]` (start value and range), fixed values as `g = 9.81`, ranges as `x: 0..10` and optionally `y: -2..2`, and marked points as `points: (1, 2) (3, 4)`. Up to six curves and six sliders; plain-text maths, not LaTeX. Use a plot whenever the shape of a function or the effect of a parameter is the point.",
].join("\n");
