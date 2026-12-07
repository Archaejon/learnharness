import type { PluginFrontendContext, PluginProblemRenderer, PluginQuestionRenderer } from "learnharness-plugin-api";
import { TYPE_ID, type MathsPayload, type MathsQuestionPayload } from "./contract.ts";

type Engine = typeof import("./engine.ts");
type Ui = PluginFrontendContext["ui"];
type State = { status: "empty" } | { status: "unready" | "ready"; value: unknown };
let loading: Promise<Engine> | undefined;
const engine = () => (loading ??= import("./engine.ts"));

const HINTS: Record<string, string> = {
  number: "Type a value, such as 3.2, 5/8, sqrt(2), 3 + 4i or 5 kN.",
  expression: "Type a formula, such as 3x^2 + sqrt(x) or e^(-2t) sin(t).",
  equation: "Type an equation, such as y = 2x + 1.",
  list: "Type the values separated by commas, such as 2, -3.",
};
const KEYS: [string, string, number?][] = [["x²", "^2"], ["xⁿ", "^"], ["√", "sqrt()", -1], ["π", "pi"], ["e", "e"], ["×", "*"], ["÷", "/"], ["( )", "()", -1], ["sin", "sin()", -1], ["cos", "cos()", -1], ["ln", "ln()", -1], ["|x|", "abs()", -1]];

/** TeX for whatever was typed, by kind; throws with a readable message while it does not parse. */
export function preview(e: Engine, kind: string, text: string): string {
  if (kind === "list") { const parts = e.splitList(text); if (!parts.length) throw new Error("Nothing to read yet."); return parts.map(p => e.tex(p, true)).join(",\\; "); }
  if (kind === "equation" && !e.splitEquation(text)) { e.tex(text); throw new Error("An equation needs one equals sign."); }
  return e.tex(text, kind !== "number");
}

interface EditorProps { input: { payload: MathsPayload }; answer: State; active: boolean; signal: AbortSignal; onChange(state: State): void }
function mountEditor(ui: Ui, container: HTMLElement, props: EditorProps) {
  const doc = container.ownerDocument, kind = props.input.payload.kind;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string) => { const n = doc.createElement(tag); n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const root = el("div", "lh-maths"), input = el("input", "lh-maths-input"), keys = el("div", "lh-maths-keys"), shown = el("div", "lh-maths-preview"), note = el("div", "lh-maths-note");
  input.type = "text"; input.spellcheck = false; input.autocomplete = "off"; input.setAttribute("autocapitalize", "off"); input.setAttribute("aria-label", "Maths answer"); input.maxLength = 600;
  input.placeholder = HINTS[kind] ?? "Type your answer";
  const initial = props.answer.status === "empty" ? "" : typeof props.answer.value === "string" ? props.answer.value : "";
  input.value = initial;
  let disposed = false, active = props.active, markdown: ReturnType<Ui["mountMarkdown"]> | undefined, lastTex = "";
  const hint = props.input.payload.hint?.trim();
  const show = (tex: string) => {
    if (tex === lastTex) return; lastTex = tex;
    const text = tex ? `$$${tex}$$` : "";
    if (markdown) markdown.update({ text }); else markdown = ui.mountMarkdown(shown, { text }, { signal: props.signal });
  };
  const refresh = (publish: boolean) => {
    const text = input.value;
    if (!text.trim()) { show(""); note.textContent = hint ?? HINTS[kind] ?? ""; note.dataset.state = "hint"; if (publish) props.onChange({ status: "empty" }); return; }
    void engine().then(e => {
      if (disposed || input.value !== text) return;
      try { show(preview(e, kind, text)); note.textContent = hint ?? ""; note.dataset.state = "hint"; if (publish) props.onChange({ status: "ready", value: text }); }
      catch (error) { note.textContent = `Not readable yet: ${error instanceof Error ? error.message : String(error)}`; note.dataset.state = "error"; if (publish) props.onChange({ status: "unready", value: text }); }
    }, () => { note.textContent = "The maths preview could not load; your answer will still be checked."; if (publish) props.onChange({ status: "ready", value: text }); });
  };
  for (const [label, insert, back] of KEYS) {
    const b = el("button", "lh-maths-key", label); b.type = "button"; b.tabIndex = -1; b.title = `Insert ${insert}`;
    b.addEventListener("click", () => {
      if (!active) return;
      const a = input.selectionStart ?? input.value.length, z = input.selectionEnd ?? a, picked = input.value.slice(a, z);
      const text = back && picked ? insert.slice(0, back) + picked + insert.slice(back) : insert;
      input.setRangeText(text, a, z, "end");
      if (back && !picked) { const at = a + insert.length + back; input.setSelectionRange(at, at); }
      input.focus(); refresh(true);
    });
    keys.append(b);
  }
  input.addEventListener("input", () => refresh(true));
  const apply = () => { input.disabled = !active; keys.hidden = !active; };
  apply(); root.append(input, keys, shown, note); container.append(root); refresh(false);
  return {
    update(next: { answer?: State; submission?: State; active: boolean }) {
      active = next.active; apply();
      const state = next.answer ?? next.submission;
      const value = !state || state.status === "empty" ? "" : typeof state.value === "string" ? state.value : "";
      if (value !== input.value) { input.value = value; refresh(false); }
    },
    focus() { input.focus(); },
    dispose() { disposed = true; try { markdown?.dispose(); } finally { root.remove(); } },
  };
}

interface Outcome { result?: unknown; error?: string }
function mountResult(ui: Ui, container: HTMLElement, o: { question?: string; answer: unknown; outcome?: Outcome; solution?: string; signal: AbortSignal; header?: HTMLElement; footer?: HTMLElement }): () => void {
  const doc = container.ownerDocument, made: { dispose(): void }[] = [], nodes: HTMLElement[] = [];
  const block = (parent: HTMLElement, cls: string) => { const n = doc.createElement("div"); n.className = cls; parent.append(n); nodes.push(n); return n; };
  const md = (parent: HTMLElement, cls: string, text: string) => made.push(ui.mountMarkdown(block(parent, cls), { text }, { signal: o.signal }));
  if (o.question) md(container, "lh-maths-prompt", o.question);
  const typed = typeof o.answer === "string" ? o.answer : "";
  const answer = block(container, "lh-maths-answer");
  const raw = doc.createElement("code"); raw.textContent = typed; answer.append(raw);
  const shown = block(answer, "lh-maths-preview");
  const result = (o.outcome && "result" in o.outcome ? o.outcome.result : undefined) as { status?: string; note?: string; kind?: string } | undefined;
  void engine().then(e => { if (o.signal.aborted) return; try { const letters = !!result?.kind && result.kind !== "number", tex = typed.includes(",") && !typed.includes("[") ? e.splitList(typed).map(p => e.tex(p, letters)).join(",\\; ") : e.tex(typed, letters); made.push(ui.mountMarkdown(shown, { text: `$$${tex}$$` }, { signal: o.signal })); } catch { /* the typed text above is enough */ } }, () => {});
  if (o.outcome) {
    const status = result?.status, slot = doc.createElement("span"); slot.className = "lh-maths-badge"; (o.header ?? container).append(slot); nodes.push(slot);
    made.push(ui.mountBadge(slot, status === "correct" ? { text: "Matches", color: "var(--color-green-500, #22c55e)" } : status === "incorrect" ? { text: "Does not match", color: "var(--color-red-500, #ef4444)" } : { text: "Not checked" }, { signal: o.signal }));
    const note = o.outcome.error ?? result?.note;
    if (note) block(o.footer ?? container, "lh-maths-note").textContent = note;
  }
  if (o.solution) {
    const details = doc.createElement("details"); details.className = "lh-maths-solution"; const summary = doc.createElement("summary"); summary.textContent = "Worked solution"; details.append(summary);
    (o.footer ?? container).append(details); nodes.push(details); md(details, "lh-maths-solution-body", o.solution);
  }
  return () => { made.forEach(m => { try { m.dispose(); } catch { /* already gone */ } }); nodes.forEach(n => n.remove()); };
}

export function activate(ctx: PluginFrontendContext): () => void {
  const undo = [
    ctx.registerQuestionRenderer({
      id: TYPE_ID, supportedContractVersions: [1],
      mountAnswerEditor: (container, props) => mountEditor(ctx.ui, container, props as unknown as EditorProps),
      mountAnswered: (container, props) => props.signal.aborted ? undefined : mountResult(ctx.ui, container, { question: props.input.question, answer: props.answer, outcome: props.grading, solution: props.input.payload.modelSolution, signal: props.signal, header: props.headerContainer, footer: props.footerContainer }),
    } satisfies PluginQuestionRenderer<MathsQuestionPayload, string>),
    ctx.registerProblemRenderer({
      id: TYPE_ID, supportedContractVersions: [1],
      mountSubmissionEditor: (container, props) => mountEditor(ctx.ui, container, { input: props.input, answer: props.submission, active: props.active, signal: props.signal, onChange: props.onChange } as unknown as EditorProps),
      mountSubmitted: (container, props) => props.signal.aborted ? undefined : mountResult(ctx.ui, container, { answer: props.submission, outcome: props.processing, signal: props.signal, header: props.headerContainer, footer: props.footerContainer }),
    } satisfies PluginProblemRenderer<MathsPayload, string>),
    ctx.registerCodeBlock({
      language: "plot",
      async mount(container, block) {
        if (block.incomplete) { const pre = container.ownerDocument.createElement("pre"); pre.className = "lh-plot-source"; pre.textContent = block.source; container.append(pre); return () => pre.remove(); }
        const e = await engine(); if (block.signal.aborted) return;
        const { mountPlot } = await import("./plot.ts"); if (block.signal.aborted) return;
        return mountPlot(container, e, block.source);
      },
    }),
  ];
  return () => undo.reverse().forEach(remove => remove());
}
