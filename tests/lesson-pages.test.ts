/**
 * Paged lessons (core/lesson-pages.ts): the transcript projected one step
 * per page. Pinned here: the page-break rules (answered questions, the
 * predict+check merge, learner turns, the handoff, scaffolding), outline
 * groups and sections, the pending tail, titles, the message→page lookup
 * and id stability under appends.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	LESSON_TITLE_MAX,
	lessonPages,
	lessonSections,
	lessonTitleText,
	pageIndexOfMessage,
	type LessonPage,
} from "../src/core/lesson-pages.ts";
import { projectView, type LhViewMessage, type LhViewPart } from "../src/core/view.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { PlanTree } from "../src/core/contracts/plan.ts";

// ─── view builders ───────────────────────────────────────────────────────────

let callN = 0;
const step = (id: string): LhViewPart => ({ type: "step-start", sourceMessageId: id });
const text = (value: string): LhViewPart => ({ type: "text", text: value, state: "done" });
function question(tool: string, input: Record<string, unknown>, answered: boolean | "error" = true): LhViewPart {
	return {
		type: `tool-${tool}`, toolCallId: `call-${++callN}`, input,
		state: answered === "error" ? "output-error" : answered ? "output-available" : "input-available",
		...(answered === true ? { output: { questionText: input.question, answers: [] } } : {}),
	};
}
const probe = (q: string, answered: boolean | "error" = true) => question("probe", { question: q }, answered);
const ask = (q: string, answered: boolean | "error" = true) => question("ask_user_question", { question: q }, answered);
const predict = (nodeId: string, q: string, answered: boolean | "error" = true) => question("quiz", { type: "predict", nodeId, question: q }, answered);
const check = (nodeId: string, q: string, answered: boolean | "error" = true) => question("quiz", { type: "check", nodeId, question: q }, answered);
const assistant = (id: string, ...parts: LhViewPart[]): LhViewMessage => ({ id, role: "assistant", parts });
const learner = (id: string, value: string): LhViewMessage => ({ id, role: "user", parts: [text(value)] });
const handoff = (id = "handoff"): LhViewMessage => ({ id, role: "user", parts: [{ type: "data-probe-handoff", id: `ph_${id}`, data: {} }] });
const marker = (id: string, type = "data-graph-context"): LhViewMessage => ({ id, role: "user", parts: [{ type, id: `d_${id}`, data: {} }] });
const steer = (id: string): LhViewMessage => ({
	id, role: "user", metadata: { subagentResult: { kind: "research" } },
	parts: [text("Research complete — the brief follows."), { type: "data-subagent-artifact", id: `sa_${id}`, data: {} }],
});

const TREE: PlanTree = {
	version: 1, edges: [],
	nodes: [{ id: "roots", title: "Roots and patterns" }, { id: "markers", title: "Person markers" }],
};

/** "messageIndex:start-end" per slice — the page's exact coverage. */
const coverage = (page: LessonPage) => page.slices.map((s) => `${s.messageIndex}:${s.startPart}-${s.endPart}`).join(" ");
const shape = (pages: LessonPage[]) => pages.map(coverage);

/** Every part of every message is on exactly one page, in order. */
function assertPartition(messages: LhViewMessage[], pages: LessonPage[]) {
	const seen: string[] = [];
	for (const page of pages) {
		assert.ok(page.slices.length > 0, `page ${page.index} is empty`);
		for (const slice of page.slices) {
			assert.ok(slice.endPart > slice.startPart, "an empty slice");
			assert.equal(messages[slice.messageIndex]!.id, slice.messageId);
			for (let p = slice.startPart; p < slice.endPart; p++) seen.push(`${slice.messageIndex}:${p}`);
		}
	}
	const all = messages.flatMap((m, mi) => m.parts.map((_, p) => `${mi}:${p}`));
	assert.deepEqual(seen, all);
	assert.deepEqual(pages.map((p) => p.index), pages.map((_, i) => i));
	assert.equal(new Set(pages.map((p) => p.id)).size, pages.length, "page ids are unique");
}

// ─── page breaks ─────────────────────────────────────────────────────────────

describe("lessonPages — page breaks", () => {
	it("an empty transcript has no pages; a lone step is one page", () => {
		assert.deepEqual(lessonPages([]), []);
		const pages = lessonPages([assistant("a1", step("a1"), text("Hello."))]);
		assert.deepEqual(shape(pages), ["0:0-2"]);
		assert.equal(pages[0]!.id, "a1");
	});

	it("probe-phase questions each end their page once answered", () => {
		const messages = [
			learner("u1", "Teach me Hebrew verbs."),
			assistant("a1",
				step("a1"), text("Let me see where you are."), probe("First?"),
				step("a2"), probe("Second?"),
				step("a3"), text("Almost done."), question("recall", { question: "Third, in your own words?" }),
				step("a4"), text("That is the assessment."),
			),
		];
		const pages = lessonPages(messages);
		assert.deepEqual(shape(pages), ["0:0-1 1:0-3", "1:3-5", "1:5-8", "1:8-10"]);
		assert.deepEqual(pages.map((p) => p.id), ["u1", "a2", "a3", "a4"]);
		assert.deepEqual(pages.map((p) => [p.answered, p.questions]), [[1, 1], [1, 1], [1, 1], [0, 0]]);
		assertPartition(messages, pages);
	});

	it("ask_user_question ends its page once answered; steps without a question never break", () => {
		const messages = [assistant("a1",
			step("a1"), { type: "tool-ls", toolCallId: "t1", state: "output-available", input: {} },
			step("a2"), { type: "tool-pdf", toolCallId: "t2", state: "output-available", input: {} },
			step("a3"), text("One thing first."), ask("Which track?"),
			step("a4"), text("Good, that track."),
		)];
		const pages = lessonPages(messages);
		assert.deepEqual(shape(pages), ["0:0-7", "0:7-9"]);
		assertPartition(messages, pages);
	});

	it("a prediction, the teaching that resolves it and the check stay on ONE page", () => {
		const messages = [assistant("a1",
			step("a1"), text("Before I explain:"), predict("roots", "What do you expect?"),
			step("a2"), text("## Resolving your prediction\n\nHere is why."), check("roots", "So which form?"),
			step("a3"), text("Right. Next idea."), predict("markers", "Guess the ending."),
			step("a4"), text("## Person markers\n\nThe endings carry the person."),
			step("a5"), check("markers", "Which ending is 'we'?"),
			step("a6"), text("Correct."),
		)];
		const pages = lessonPages(messages, { tree: TREE });
		// [prediction + teaching + check] | [reaction + prediction + teaching + check] | [reaction]
		assert.deepEqual(shape(pages), ["0:0-6", "0:6-13", "0:13-15"]);
		assert.deepEqual(pages.map((p) => [p.answered, p.questions]), [[2, 2], [2, 2], [0, 0]]);
		assertPartition(messages, pages);
	});

	it("explain predictions merge the same way; a probe-phase recall does not", () => {
		const explainPredict = question("explain", { type: "predict", nodeId: "roots", question: "Predict in your own words." });
		const explainCheck = question("explain", { type: "check", nodeId: "roots", question: "Explain it back." });
		const pages = lessonPages([assistant("a1",
			step("a1"), explainPredict,
			step("a2"), text("The teaching."), explainCheck,
			step("a3"), text("Good."),
		)]);
		assert.deepEqual(shape(pages), ["0:0-5", "0:5-7"]);
		// `type: "predict"` on a probe-phase tool is not a teach prediction.
		const recall = question("recall", { type: "predict", question: "Recall it." });
		assert.deepEqual(shape(lessonPages([assistant("a1", step("a1"), recall, step("a2"), text("Next."))])), ["0:0-2", "0:2-4"]);
	});

	it("plugin teach questions follow the same rules (answered check breaks, prediction does not)", () => {
		const plugin = (type: "predict" | "check", state: string): LhViewPart => {
			const toolCallId = `call-${++callN}`;
			return {
				type: "tool-plugin_question", toolCallId, state,
				pluginQuestion: { status: "posed", snapshot: {
					protocolVersion: 1, pluginId: "fixture", typeId: "code", label: "Code question", variant: "teach",
					questionId: `question-${toolCallId}`, contractVersion: 1,
					occurrence: { messageId: "a1", contentIndex: 0, toolCallId, toolName: "plugin_question" },
					input: { question: `Plugin ${type}?`, payload: { reference: "x" }, type, nodeId: "roots" },
					questionSchema: { type: "object", properties: { reference: { type: "string" } }, required: ["reference"], additionalProperties: false },
					answerSchema: { type: "string" },
					showThinking: true, requiresAnswerRefinement: false,
				} },
			};
		};
		const messages = [assistant("a1",
			step("a1"), plugin("predict", "output-available"),
			step("a2"), text("Teaching."), plugin("check", "output-available"),
			step("a3"), text("After."),
		)];
		const pages = lessonPages(messages, { tree: TREE });
		assertPartition(messages, pages);
		assert.deepEqual(shape(pages), ["0:0-5", "0:5-7"]);
		assert.deepEqual([pages[0]!.questions, pages[0]!.answered, pages[0]!.group.key], [2, 2, "node:roots"]);
		assert.equal(pages[0]!.title, "Plugin check?");
		// A pending plugin question holds the tail; an unreadable one still counts as a question.
		const waiting = lessonPages([assistant("a1", step("a1"), plugin("check", "input-available"))]);
		assert.deepEqual([waiting[0]!.questions, waiting[0]!.answered, waiting[0]!.hasPending], [1, 0, true]);
		const unreadable = lessonPages([assistant("a1",
			step("a1"), { type: "tool-plugin_question", toolCallId: "u1", state: "output-available", pluginQuestion: { status: "unreadable" } },
			step("a2"), text("After."),
		)]);
		assert.deepEqual(shape(unreadable), ["0:0-2", "0:2-4"]);
	});

	it("an unanswered question never breaks; an errored call is retry noise, not a question", () => {
		const messages = [assistant("a1",
			step("a1"), probe("Malformed?", "error"),
			step("a2"), probe("Asked properly?"),
			step("a3"), text("Now:"), probe("Still waiting?", false),
		)];
		const pages = lessonPages(messages);
		assert.deepEqual(shape(pages), ["0:0-4", "0:4-7"]);
		assert.deepEqual([pages[0]!.questions, pages[0]!.answered], [1, 1]);
		assert.deepEqual([pages[1]!.questions, pages[1]!.answered, pages[1]!.hasPending], [1, 0, true]);
	});

	it("parallel questions in one step break only once the LAST of them is answered", () => {
		const waiting = lessonPages([assistant("a1", step("a1"), probe("One?"), probe("Two?", false), step("a2"), text("…"))]);
		assert.deepEqual(shape(waiting), ["0:0-5"]);
		const done = lessonPages([assistant("a1", step("a1"), probe("One?"), probe("Two?"), step("a2"), text("…"))]);
		assert.deepEqual(shape(done), ["0:0-3", "0:3-5"]);
	});

	it("a learner message starts a page holding the message and the reply that follows", () => {
		const messages = [
			learner("u1", "Start."),
			assistant("a1", step("a1"), text("Opening."), step("a2"), text("More.")),
			learner("u2", "Wait, why?"),
			assistant("a3", step("a3"), text("Because."), check("roots", "Clear now?")),
			assistant("a4", step("a4"), text("Yes.")),
		];
		const pages = lessonPages(messages, { tree: TREE });
		assert.deepEqual(shape(pages), ["0:0-1 1:0-4", "2:0-1 3:0-3", "4:0-2"]);
		assert.deepEqual(pages.map((p) => p.id), ["u1", "u2", "a4"]);
		assertPartition(messages, pages);
	});

	it("an image-only learner message is a learner turn", () => {
		const image: LhViewMessage = { id: "u2", role: "user", parts: [{ type: "image", data: "…", mimeType: "image/png" }] };
		const pages = lessonPages([assistant("a1", step("a1"), text("Hi.")), image, assistant("a2", step("a2"), text("I see."))]);
		assert.deepEqual(shape(pages), ["0:0-2", "1:0-1 2:0-2"]);
	});

	it("the probe handoff starts a page; the plan presentation belongs with it", () => {
		const messages = [
			assistant("a1", step("a1"), probe("Last probe?"), step("a2"), text("Assessment done.")),
			handoff(),
			assistant("a3", step("a3"), { type: "tool-plan_init", toolCallId: "p1", state: "output-available", input: {}, output: { ok: true, tree: TREE } }, step("a4"), text("## The approach\n\nHere is the plan.")),
		];
		const pages = lessonPages(messages, { tree: TREE });
		assert.deepEqual(shape(pages), ["0:0-2", "0:2-4", "1:0-1 2:0-4"]);
		assert.equal(pages[2]!.id, "handoff");
		assert.deepEqual(pages.map((p) => p.group.key), ["assessment", "assessment", "plan"]);
		assert.equal(pages[2]!.title, "The approach");
		assertPartition(messages, pages);
	});

	it("scaffolding never starts a page of its own: it stays on the page it falls in", () => {
		const messages = [
			marker("g1"), // the graph-context card above the first learner message
			learner("u1", "Start."),
			assistant("a1", step("a1"), text("Working on it.")),
			steer("s1"), // a sub-agent delivery mid-page (no answered question before it)
			assistant("a2", step("a2"), text("The research says…")),
			marker("c1", "data-compaction"),
			assistant("a3", step("a3"), text("Continuing.")),
		];
		const pages = lessonPages(messages);
		assert.deepEqual(shape(pages), ["0:0-1 1:0-1 2:0-2 3:0-2 4:0-2 5:0-1 6:0-2"]);
		assert.equal(pages[0]!.id, "g1");
		assertPartition(messages, pages);
	});

	it("scaffolding at a break opens the NEXT page once something follows it, and stays put until then", () => {
		const before = [
			assistant("a1", step("a1"), text("Teaching."), check("roots", "Got it?")),
			steer("s1"),
		];
		// Nothing after the delivery yet: no scaffolding-only page.
		assert.deepEqual(shape(lessonPages(before)), ["0:0-3 1:0-2"]);
		const after = [...before, assistant("a2", step("a2"), text("The research says…"))];
		const pages = lessonPages(after);
		assert.deepEqual(shape(pages), ["0:0-3", "1:0-2 2:0-2"]);
		assert.deepEqual(pages.map((p) => p.id), ["a1", "s1"]);
		assertPartition(after, pages);
		// A learner message right after the delivery joins that page too.
		const withLearner = [...before, learner("u2", "And?"), assistant("a2", step("a2"), text("Well."))];
		assert.deepEqual(shape(lessonPages(withLearner)), ["0:0-3", "1:0-2 2:0-1 3:0-2"]);
	});

	it("empty view messages are skipped, never an empty page", () => {
		const messages = [assistant("a1", step("a1"), text("One.")), { id: "x", role: "user" as const, parts: [] }, learner("u2", "Two.")];
		assert.deepEqual(shape(lessonPages(messages)), ["0:0-2", "2:0-1"]);
	});
});

// ─── the pending tail ────────────────────────────────────────────────────────

describe("lessonPages — the pending tail", () => {
	it("only the last page can be pending: a pending question or a live turn", () => {
		const settled = [assistant("a1", step("a1"), probe("One?"), step("a2"), text("Done."))];
		assert.deepEqual(lessonPages(settled).map((p) => p.hasPending), [false, false]);
		assert.deepEqual(lessonPages(settled, { live: true }).map((p) => p.hasPending), [false, true]);
		const waiting = [assistant("a1", step("a1"), probe("One?"), step("a2"), probe("Two?", false))];
		assert.deepEqual(lessonPages(waiting).map((p) => p.hasPending), [false, true]);
	});

	it("a dangling unanswered call on an EARLIER page is not the pending tail", () => {
		const pages = lessonPages([
			assistant("a1", step("a1"), probe("Abandoned?", false)),
			learner("u2", "Moving on."),
			assistant("a2", step("a2"), text("Fine.")),
		]);
		assert.deepEqual(pages.map((p) => p.hasPending), [false, false]);
		assert.deepEqual([pages[0]!.questions, pages[0]!.answered], [1, 0]);
	});

	it("a streaming step after an answered question is its own (last) page", () => {
		const pages = lessonPages([assistant("a1",
			step("a1"), check("roots", "Ready?"),
			step("a2"), { type: "reasoning", id: "a2-r0", text: "", state: "done" },
		)], { live: true });
		assert.deepEqual(shape(pages), ["0:0-2", "0:2-4"]);
		assert.equal(pages[1]!.hasPending, true);
		assert.equal(pages[1]!.title, "Step 2");
	});
});

// ─── groups and sections ─────────────────────────────────────────────────────

describe("lessonPages — outline groups", () => {
	const session = (): LhViewMessage[] => [
		learner("u1", "Teach me."),
		assistant("a1", step("a1"), probe("Probe one?"), step("a2"), text("Assessment over.")),
		handoff(),
		assistant("a3", step("a3"), text("## The plan\n\nTwo ideas.")),
		learner("u2", "Go on."),
		assistant("a4",
			step("a4"), text("First idea."), predict("roots", "Predict?"),
			step("a5"), text("## Roots\n\nTeaching."), check("roots", "Check roots?"),
			step("a6"), text("Good. A detour with no question."),
		),
		learner("u3", "A side remark."),
		assistant("a7",
			step("a7"), text("Noted."),
			step("a8"), text("## Markers\n\nTeaching."), check("markers", "Check markers?"),
			step("a9"), text("Back to roots."), check("roots", "Roots again?"),
			step("a10"), check("gone-node", "A node the tree dropped?"),
			step("a11"), text("Wrapping up."),
		),
	];

	it("assessment → plan → node groups, with inheritance and unknown nodes", () => {
		const messages = session();
		const pages = lessonPages(messages, { tree: TREE });
		assertPartition(messages, pages);
		assert.deepEqual(pages.map((p) => `${p.group.key}|${p.group.title}`), [
			"assessment|Assessment", // u1 + probe
			"assessment|Assessment", // "Assessment over."
			"plan|Plan", // handoff + plan
			"node:roots|Roots and patterns", // u2 + predict + teaching + check
			"node:roots|Roots and patterns", // reaction, no question: inherits
			"node:markers|Person markers", // u3 + "Noted." + markers check
			"node:roots|Roots and patterns", // revisit
			"lesson|Lesson", // tagged with an id the tree no longer has
			"lesson|Lesson", // inherits the previous page's group
		]);
	});

	it("a page with several tagged questions takes the LAST node the tree knows", () => {
		const pages = lessonPages([assistant("a1",
			step("a1"), predict("roots", "P?"),
			step("a2"), predict("markers", "P2?"),
			step("a3"), predict("gone-node", "P3?"),
		)], { tree: TREE });
		assert.equal(pages.length, 1);
		assert.equal(pages[0]!.group.key, "node:markers");
	});

	it("without a tree every teach page is the Lesson group; before any handoff it is Assessment", () => {
		const pages = lessonPages(session());
		assert.deepEqual(pages.map((p) => p.group.key), ["assessment", "assessment", "plan", "lesson", "lesson", "lesson", "lesson", "lesson", "lesson"]);
		assert.deepEqual(lessonPages(session(), { tree: null }).map((p) => p.group.key), pages.map((p) => p.group.key));
	});

	it("a tagged question flips to teach even when no handoff marker exists", () => {
		const pages = lessonPages([
			assistant("a1", step("a1"), text("Intro."), check("roots", "Q?"), step("a2"), text("After.")),
		], { tree: TREE });
		assert.deepEqual(pages.map((p) => p.group.key), ["node:roots", "node:roots"]);
	});

	it("sections: consecutive pages of a group merge; a revisited node is a NEW section", () => {
		const pages = lessonPages(session(), { tree: TREE });
		const sections = lessonSections(pages);
		assert.deepEqual(sections.map((s) => [s.title, s.pages.map((p) => p.index)]), [
			["Assessment", [0, 1]],
			["Plan", [2]],
			["Roots and patterns", [3, 4]],
			["Person markers", [5]],
			["Roots and patterns", [6]],
			["Lesson", [7, 8]],
		]);
		assert.deepEqual(lessonSections([]), []);
		assert.deepEqual(sections.flatMap((s) => s.pages), pages);
	});
});

// ─── titles ──────────────────────────────────────────────────────────────────

describe("lessonPages — titles", () => {
	const titleOf = (...parts: LhViewPart[]) => lessonPages([assistant("a1", step("a1"), ...parts)])[0]!.title;

	it("the first Markdown heading (# to ####) wins, wherever it sits on the page", () => {
		assert.equal(titleOf(text("Some lead-in.\n\n### The **chain** rule\n\nBody."), probe("Q?")), "The chain rule");
		assert.equal(titleOf(text("No heading here."), text("#### Later `heading`")), "Later heading");
		assert.equal(titleOf(text("# One\n\n## Two")), "One");
	});

	it("##### is not a title heading; a # line inside a code fence is not a heading", () => {
		assert.equal(titleOf(text("##### Too deep"), probe("The question?")), "The question?");
		assert.equal(titleOf(text("```sh\n# a comment\n```\n\nAfter the code.")), "After the code.");
	});

	it("no heading → the page's LAST question; no question → the first non-empty line", () => {
		assert.equal(titleOf(text("Lead-in."), probe("First?"), probe("Second **one**?", false)), "Second one?");
		assert.equal(titleOf(text("\n\n> [!NOTE]\n> *Quoted* opening line.\n\nMore.")), "Quoted opening line.");
		assert.equal(titleOf(text("---\n\n| a | b |\n| --- | --- |\n\n- A `bulleted` start")), "| a | b |");
	});

	it("a learner page falls back to the learner's own words; an empty page to its step number", () => {
		const pages = lessonPages([learner("u1", "  \nWhy is the sky blue?\nSecond line."), assistant("a1", step("a1"), { type: "reasoning", id: "r", text: "", state: "done" })]);
		assert.equal(pages[0]!.title, "Why is the sky blue?");
		assert.equal(lessonPages([assistant("a1", step("a1"), { type: "tool-ls", toolCallId: "t", state: "output-available", input: {} })])[0]!.title, "Step 1");
		assert.equal(lessonPages([handoff(), assistant("a1", step("a1"), { type: "tool-research", toolCallId: "t", state: "output-available", input: {} })])[0]!.title, "Planning");
		// A sub-agent delivery's teacher-facing text is never the title.
		assert.equal(lessonPages([steer("s1")])[0]!.title, "Step 1");
	});

	it("lessonTitleText strips emphasis, inline code and math markers, collapses whitespace, clips at ~60", () => {
		assert.equal(lessonTitleText("##  A   **bold**   and _quiet_ `code` title ##"), "A bold and quiet code title");
		assert.equal(lessonTitleText("In $\\text{REI 90}$, what do the letters mean?"), "In REI 90, what do the letters mean?");
		assert.equal(lessonTitleText("See [the docs](https://example.com) for snake_case_names"), "See the docs for snake_case_names");
		assert.equal(lessonTitleText("1. ~~Struck~~ item"), "Struck item");
		const long = lessonTitleText(`${"word ".repeat(30)}end`);
		assert.equal(Array.from(long).length <= LESSON_TITLE_MAX, true);
		assert.match(long, /…$/);
		assert.doesNotMatch(long, / …$/);
		const exact = "x".repeat(LESSON_TITLE_MAX);
		assert.equal(lessonTitleText(exact), exact, "exactly at the limit is not clipped");
	});
});

// ─── lookup and stability ────────────────────────────────────────────────────

describe("pageIndexOfMessage and id stability", () => {
	const base = (): LhViewMessage[] => [
		learner("u1", "Start."),
		assistant("a1", step("a1"), probe("One?"), step("a2"), text("Between."), probe("Two?"), step("a3"), text("Third step.")),
	];

	it("finds the page of a native message id (a step's source id, a learner id); -1 otherwise", () => {
		const pages = lessonPages(base());
		assert.equal(pageIndexOfMessage(pages, "u1"), 0);
		assert.equal(pageIndexOfMessage(pages, "a1"), 0);
		assert.equal(pageIndexOfMessage(pages, "a2"), 1);
		assert.equal(pageIndexOfMessage(pages, "a3"), 2);
		assert.equal(pageIndexOfMessage(pages, "nope"), -1);
		assert.equal(pageIndexOfMessage(pages, ""), -1);
		assert.equal(pageIndexOfMessage([], "a1"), -1);
	});

	it("a step that merges into an earlier page is still found (prediction + check)", () => {
		const pages = lessonPages([assistant("a1", step("a1"), predict("roots", "P?"), step("a2"), text("Teaching."), check("roots", "C?"), step("a3"), text("Next."))]);
		assert.equal(pageIndexOfMessage(pages, "a2"), 0);
		assert.equal(pageIndexOfMessage(pages, "a3"), 1);
	});

	it("appending later messages never changes earlier pages' ids or coverage", () => {
		const before = lessonPages(base());
		const grown = base();
		grown[1]!.parts.push(probe("Three?"), step("a4"), text("Fourth step."));
		grown.push(learner("u5", "More."), assistant("a5", step("a5"), text("Sure.")));
		const after = lessonPages(grown);
		assert.deepEqual(after.slice(0, 2).map((p) => [p.id, coverage(p), p.title]), before.slice(0, 2).map((p) => [p.id, coverage(p), p.title]));
		assert.equal(after[2]!.id, before[2]!.id, "the growing tail keeps its id");
		assert.deepEqual(after.map((p) => p.id), ["u1", "a2", "a3", "a4", "u5"]);
	});

	it("ids survive a plan block splicing into the group (part indices shift, ids do not)", () => {
		const planInit: LhViewPart = { type: "tool-plan_init", toolCallId: "p1", state: "output-available", input: {}, output: { ok: true } };
		const build = (withBlock: boolean) => [assistant("a1",
			step("a1"), planInit, ...(withBlock ? [{ type: "data-plan-block", id: "pb", data: {} } as LhViewPart] : []),
			step("a2"), text("The plan."), ask("Happy with it?"),
			step("a3"), text("Then we begin."),
		)];
		const bare = lessonPages(build(false));
		const spliced = lessonPages(build(true));
		assert.deepEqual(spliced.map((p) => p.id), bare.map((p) => p.id));
		assert.deepEqual(shape(bare), ["0:0-5", "0:5-7"]);
		assert.deepEqual(shape(spliced), ["0:0-6", "0:6-8"]);
	});

	it("legacy empty ids still yield unique page ids", () => {
		const pages = lessonPages([
			{ id: "", role: "user", parts: [text("Old record.")] },
			assistant("", { type: "step-start" }, probe("One?"), { type: "step-start" }, text("Two.")),
		]);
		assert.equal(new Set(pages.map((p) => p.id)).size, pages.length);
		assert.ok(pages.every((p) => p.id.length > 0));
	});
});

// ─── through the real projection ─────────────────────────────────────────────

describe("lessonPages over projectView", () => {
	const stamp = { api: "openai-completions", provider: "openrouter", model: "test", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, stopReason: "toolUse", timestamp: 0 };
	const native = (id: string, content: unknown[]): LhMessage => ({ id, role: "assistant", content, ...stamp }) as never;
	const callBlock = (id: string, name: string, args: unknown) => ({ type: "toolCall", id, name, arguments: args });
	const answer = (id: string, toolCallId: string, toolName: string, details: unknown): LhMessage =>
		({ id, role: "toolResult", toolCallId, toolName, content: [{ type: "text", text: "ok" }], details, isError: false, timestamp: 0 }) as never;

	it("answers attach to their calls and the reaction continues in the same group — paging splits it by step", () => {
		const record: LhMessage[] = [
			{ id: "u1", role: "user", content: "Teach me.", timestamp: 0 } as never,
			native("a1", [{ type: "text", text: "A warm-up." }, callBlock("c1", "probe", { question: "What is a root?" })]),
			answer("r1", "c1", "probe", { kind: "quiz", questionText: "What is a root?", dontKnow: false, answers: [] }),
			native("a2", [{ type: "text", text: "## Roots\n\nThree consonants." }, callBlock("c2", "quiz", { type: "predict", nodeId: "roots", question: "Guess." })]),
			answer("r2", "c2", "quiz", { kind: "quiz", questionText: "Guess.", dontKnow: false, answers: [] }),
			native("a3", [{ type: "text", text: "Here is why." }, callBlock("c3", "quiz", { type: "check", nodeId: "roots", question: "Now check." })]),
		];
		const view = projectView(record);
		assert.equal(view.length, 2, "one learner message, one assistant group");
		const pages = lessonPages(view, { tree: TREE });
		assertPartition(view, pages);
		assert.deepEqual(pages.map((p) => p.id), ["u1", "a2"]);
		assert.deepEqual(pages.map((p) => p.title), ["What is a root?", "Roots"]);
		assert.deepEqual(pages.map((p) => p.group.key), ["assessment", "node:roots"]);
		assert.deepEqual(pages.map((p) => [p.answered, p.questions, p.hasPending]), [[1, 1, false], [1, 2, true]]);
		assert.equal(pageIndexOfMessage(pages, "a3"), 1, "the check's step is on the prediction's page");

		// The learner answers the check; the reaction starts a new page.
		const next = [...record,
			answer("r3", "c3", "quiz", { kind: "quiz", questionText: "Now check.", dontKnow: false, answers: [] }),
			native("a4", [{ type: "text", text: "Exactly right." }]),
		];
		const nextPages = lessonPages(projectView(next), { tree: TREE });
		assert.deepEqual(nextPages.map((p) => p.id), ["u1", "a2", "a4"]);
		assert.deepEqual(nextPages.map((p) => p.group.key), ["assessment", "node:roots", "node:roots"]);
		assert.deepEqual(nextPages.slice(0, 2).map(coverage), pages.map(coverage).map((c, i) => i === 1 ? c : c));
	});
});
