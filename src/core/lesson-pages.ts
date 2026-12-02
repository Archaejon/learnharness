/**
 * PAGED LESSONS: the transcript projected ONE STEP PER PAGE, with an outline
 * grouped by topic (Appearance → Paged lessons; teaching sessions only).
 *
 * A client-side projection over the VIEW messages (core/view.ts) and nothing
 * else: no stored format, no server state, no React. The continuous
 * transcript stays the canon; a page is a list of SLICES, each a contiguous
 * run of one view message's parts, so the renderer shows a page by skipping
 * everything outside its slices and renders every part exactly as before.
 *
 * PAGE BREAKS
 * - Inside an assistant view message the only candidate breaks are its
 *   `step-start` parts (one per native assistant message). A page starts at
 *   a step-start when the PREVIOUS step's last question was ANSWERED —
 *   except a teach PREDICTION (quiz/explain, or a plugin teach question,
 *   with input.type "predict"): a prediction, the teaching that resolves it
 *   and the check that follows are one page. Probe questions and
 *   ask_user_question each end their page once answered.
 * - A learner message (text or images) starts a page: the message and the
 *   reply that follows, up to the next break.
 * - The probe→teach handoff marker starts a page (the plan presentation
 *   belongs with it).
 * - Other user-role scaffolding (graph context, compaction dividers,
 *   sub-agent deliveries, practice markers) never starts a page of its own.
 *   It stays on the page it falls in; at a break it opens the NEXT page
 *   (a delivery belongs with the teacher's response to it), and when nothing
 *   follows it yet it stays on the last page — a page is never scaffolding
 *   alone.
 *
 * Page ids are the native id of the page's first element (the learner or
 * marker message, or the step-start's source message), so they do not move
 * when later messages append or when a plan block splices into a group.
 */

import type { PlanTree } from "./contracts/plan.ts";
import { QUESTION_TOOLS } from "./pending.ts";
import { posedPluginQuestionOfPart } from "./tool-parts.ts";
import type { LhViewMessage, LhViewPart } from "./view.ts";

/** A contiguous run of ONE view message's parts ([startPart, endPart)). */
export interface LessonPageSlice {
	messageIndex: number;
	messageId: string;
	startPart: number;
	/** Exclusive. */
	endPart: number;
}

export interface LessonPageGroup {
	key: string;
	title: string;
}

export interface LessonPage {
	/** Stable across appends: the native id of the page's first element. */
	id: string;
	index: number;
	/** The outline section this page belongs to. */
	group: LessonPageGroup;
	/** Short outline label. */
	title: string;
	slices: LessonPageSlice[];
	/** Native message ids on this page (learner messages and every step's
	 *  source message): what `#message-<id>` anchors and citations name. */
	messageIds: string[];
	/** The page holds an unanswered question, or is the live tail. */
	hasPending: boolean;
	answered: number;
	questions: number;
}

/** Consecutive pages of one group: one outline section. A topic revisited
 *  later is a NEW section (non-adjacent runs never merge). */
export interface LessonSection {
	key: string;
	title: string;
	pages: LessonPage[];
}

export const LESSON_GROUP_ASSESSMENT: LessonPageGroup = { key: "assessment", title: "Assessment" };
export const LESSON_GROUP_PLAN: LessonPageGroup = { key: "plan", title: "Plan" };
export const LESSON_GROUP_LESSON: LessonPageGroup = { key: "lesson", title: "Lesson" };

/** Outline labels are clipped to this many characters (ellipsis included). */
export const LESSON_TITLE_MAX = 60;

const QUESTION_PART_TYPES: ReadonlySet<string> = new Set(QUESTION_TOOLS.map((tool) => `tool-${tool}`));

function isQuestionPart(part: LhViewPart): boolean {
	return part.pluginQuestion !== undefined || QUESTION_PART_TYPES.has(part.type);
}

function inputOf(part: LhViewPart): { type?: unknown; nodeId?: unknown; question?: unknown } | undefined {
	const input = part.pluginQuestion !== undefined ? posedPluginQuestionOfPart(part)?.input : part.input;
	return input && typeof input === "object" ? (input as { type?: unknown; nodeId?: unknown; question?: unknown }) : undefined;
}

/** A teach-phase quizzing question (the node-tagged mechanics): quiz/explain,
 *  or a plugin question posed in its teach variant. */
function isTeachQuestionPart(part: LhViewPart): boolean {
	if (part.pluginQuestion !== undefined) return posedPluginQuestionOfPart(part)?.variant === "teach";
	return part.type === "tool-quiz" || part.type === "tool-explain";
}

function isPrediction(part: LhViewPart): boolean {
	return isTeachQuestionPart(part) && inputOf(part)?.type === "predict";
}

function taggedNodeId(part: LhViewPart): string | null {
	if (!isTeachQuestionPart(part)) return null;
	const nodeId = inputOf(part)?.nodeId;
	return typeof nodeId === "string" && nodeId.length > 0 ? nodeId : null;
}

type UserKind = "learner" | "handoff" | "marker";

/** Sub-agent deliveries and aborts carry teacher-facing text: scaffolding,
 *  never a learner turn (the transcript-rows rule, restated for core). */
function userKind(message: LhViewMessage): UserKind {
	if (message.parts.some((part) => part.type === "data-probe-handoff")) return "handoff";
	if ((message.metadata as { subagentResult?: unknown } | undefined)?.subagentResult != null) return "marker";
	return message.parts.some((part) => part.type === "text" || part.type === "image") ? "learner" : "marker";
}

// ─── titles ──────────────────────────────────────────────────────────────────

const HEADING_LINE = /^ {0,3}#{1,4}[ \t]+\S/;
const HEADING_ANYWHERE = /^ {0,3}#{1,4}[ \t]+\S/m;
const FENCE_LINE = /^ {0,3}(```|~~~)/;
/** Lines that are structure, not words: callout markers, rules, table
 *  separators. */
const STRUCTURAL_LINE = /^[\s>]*(\[![A-Za-z]+\][+-]?|[-*_=]{3,}|\|?[\s:|-]+\|[\s:|-]*)\s*$/;

/** Markdown source → one plain outline label: emphasis, inline-code and
 *  math delimiters dropped, whitespace collapsed, clipped with an ellipsis. */
export function lessonTitleText(source: string): string {
	let text = source
		.replace(/^\s*(?:>\s*)*/, "")
		.replace(/^#{1,6}[ \t]+/, "")
		.replace(/[ \t]+#+\s*$/, "")
		.replace(/^(?:[-*+]|\d+[.)])[ \t]+/, "")
		.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/\\text\{([^{}]*)\}/g, "$1")
		.replace(/~~|[`*$]/g, "")
		.replace(/(^|[\s([{"'])_+(?=\S)/g, "$1")
		.replace(/(\S)_+(?=$|[\s)\]}.,;:!?"'])/g, "$1")
		.replace(/\s+/g, " ")
		.trim();
	const characters = Array.from(text);
	if (characters.length > LESSON_TITLE_MAX) text = `${characters.slice(0, LESSON_TITLE_MAX - 1).join("").trimEnd()}…`;
	return text;
}

function firstHeading(text: string): string | null {
	if (!HEADING_ANYWHERE.test(text)) return null;
	let fenced = false;
	for (const line of text.split("\n")) {
		if (FENCE_LINE.test(line)) { fenced = !fenced; continue; }
		if (!fenced && HEADING_LINE.test(line)) {
			const title = lessonTitleText(line);
			if (title) return title;
		}
	}
	return null;
}

function firstLine(text: string): string | null {
	let fenced = false;
	for (const line of text.split("\n")) {
		if (FENCE_LINE.test(line)) { fenced = !fenced; continue; }
		if (fenced || STRUCTURAL_LINE.test(line)) continue;
		const title = lessonTitleText(line);
		if (title) return title;
	}
	return null;
}

// ─── the projection ──────────────────────────────────────────────────────────

interface Draft {
	id: string;
	slices: LessonPageSlice[];
	messageIds: string[];
	/** Holds more than scaffolding: a learner message, the handoff, or any
	 *  assistant step. */
	substantive: boolean;
	handoff: boolean;
	taggedNodeIds: string[];
	/** Teaching had already begun when this page opened. */
	teachBefore: boolean;
	questions: number;
	answered: number;
	pending: boolean;
	teacherTexts: string[];
	learnerTexts: string[];
	lastQuestion: string | null;
}

export function lessonPages(
	messages: readonly LhViewMessage[],
	opts: { tree?: PlanTree | null; /** A turn is running: the last page is the live tail. */ live?: boolean } = {},
): LessonPage[] {
	const drafts: Draft[] = [];
	// (`as`: assigned inside `open`, so control flow must not narrow it to null.)
	let current = null as Draft | null;
	/** The step just walked ended on an answered, page-closing question. */
	let breakOwed = false;
	let teachSeen = false;

	const open = (id: string, messageIndex: number, part: number): Draft => {
		const draft: Draft = {
			id: id || `page-${messageIndex}-${part}`, slices: [], messageIds: [], substantive: false, handoff: false,
			taggedNodeIds: [], teachBefore: teachSeen, questions: 0, answered: 0, pending: false,
			teacherTexts: [], learnerTexts: [], lastQuestion: null,
		};
		drafts.push(draft);
		current = draft;
		breakOwed = false;
		return draft;
	};
	const cover = (draft: Draft, messageIndex: number, messageId: string, startPart: number, endPart: number) => {
		if (endPart <= startPart) return;
		const last = draft.slices.at(-1);
		if (last && last.messageIndex === messageIndex && last.endPart === startPart) last.endPart = endPart;
		else draft.slices.push({ messageIndex, messageId, startPart, endPart });
	};
	const noteMessageId = (draft: Draft, id: string | undefined) => {
		if (id && !draft.messageIds.includes(id)) draft.messageIds.push(id);
	};

	for (const [messageIndex, message] of messages.entries()) {
		if (message.parts.length === 0) continue;

		if (message.role === "user") {
			const kind = userKind(message);
			// A learner turn or the handoff opens a page — but a page that so far
			// holds only scaffolding (the graph-context card above the first
			// message) takes it in rather than standing alone.
			const opens = !current || ((kind !== "marker" || breakOwed) && current.substantive);
			const draft: Draft = opens ? open(message.id, messageIndex, 0) : current!;
			if (kind !== "marker") { draft.substantive = true; breakOwed = false; }
			if (kind === "handoff") draft.handoff = true;
			cover(draft, messageIndex, message.id, 0, message.parts.length);
			noteMessageId(draft, message.id);
			if (kind === "learner") {
				for (const part of message.parts) if (part.type === "text" && part.text) draft.learnerTexts.push(part.text);
			}
			continue;
		}

		// An assistant group: walk it step by step.
		let stepStart = 0;
		for (let index = 0; index <= message.parts.length; index++) {
			const atEnd = index === message.parts.length;
			if (!atEnd && (index === 0 || message.parts[index]!.type !== "step-start")) continue;
			// Close the step [stepStart, index).
			if (index > stepStart) {
				const first = message.parts[stepStart]!;
				const sourceId = first.type === "step-start" ? first.sourceMessageId : undefined;
				const draft: Draft = !current || (breakOwed && current.substantive)
					? open(sourceId ?? (stepStart === 0 ? message.id : ""), messageIndex, stepStart)
					: current;
				breakOwed = false;
				draft.substantive = true;
				cover(draft, messageIndex, message.id, stepStart, index);
				noteMessageId(draft, sourceId ?? (stepStart === 0 ? message.id : undefined));
				let lastQuestion: LhViewPart | null = null;
				for (let p = stepStart; p < index; p++) {
					const part = message.parts[p]!;
					if (part.type === "text") {
						if (part.text) draft.teacherTexts.push(part.text);
						continue;
					}
					// A call that errored back to the agent is retry noise, not a question.
					if (!isQuestionPart(part) || part.state === "output-error") continue;
					lastQuestion = part;
					draft.questions++;
					if (part.state === "output-available") draft.answered++;
					else draft.pending = true;
					const question = inputOf(part)?.question;
					if (typeof question === "string" && question.trim()) draft.lastQuestion = question;
					const nodeId = taggedNodeId(part);
					if (nodeId !== null) { draft.taggedNodeIds.push(nodeId); teachSeen = true; }
				}
				breakOwed = lastQuestion !== null && lastQuestion.state === "output-available" && !isPrediction(lastQuestion);
			}
			stepStart = index;
		}
	}

	// Scaffolding that opened a page at a break but has nothing after it yet
	// stays on the page before it: a page is never scaffolding alone.
	const tail = drafts.at(-1);
	if (tail && !tail.substantive && drafts.length > 1) {
		drafts.pop();
		const previous = drafts.at(-1)!;
		for (const slice of tail.slices) cover(previous, slice.messageIndex, slice.messageId, slice.startPart, slice.endPart);
		for (const id of tail.messageIds) noteMessageId(previous, id);
	}

	const nodeTitles = new Map((opts.tree?.nodes ?? []).map((node) => [node.id, node.title] as const));
	let handoffSeen = false;
	let previousGroup: LessonPageGroup | null = null;
	return drafts.map((draft, index): LessonPage => {
		handoffSeen ||= draft.handoff;
		let group: LessonPageGroup;
		if (draft.taggedNodeIds.length > 0) {
			const nodeId = draft.taggedNodeIds.findLast((id) => nodeTitles.has(id));
			group = nodeId === undefined ? LESSON_GROUP_LESSON : { key: `node:${nodeId}`, title: nodeTitles.get(nodeId) || nodeId };
		} else if (draft.teachBefore) {
			group = previousGroup ?? LESSON_GROUP_LESSON;
		} else {
			group = handoffSeen ? LESSON_GROUP_PLAN : LESSON_GROUP_ASSESSMENT;
		}
		previousGroup = group;
		let title: string | null = null;
		for (const text of draft.teacherTexts) if ((title = firstHeading(text)) !== null) break;
		if (title === null && draft.lastQuestion !== null) title = firstLine(draft.lastQuestion);
		if (title === null) for (const text of draft.teacherTexts) if ((title = firstLine(text)) !== null) break;
		if (title === null) for (const text of draft.learnerTexts) if ((title = firstLine(text)) !== null) break;
		return {
			id: draft.id,
			index,
			group,
			title: title ?? (draft.handoff ? "Planning" : `Step ${index + 1}`),
			slices: draft.slices,
			messageIds: draft.messageIds,
			// Only the tail can be waiting: an unanswered call on an earlier page
			// is a dangling legacy record, not the question in the dock.
			hasPending: index === drafts.length - 1 && (draft.pending || opts.live === true),
			answered: draft.answered,
			questions: draft.questions,
		};
	});
}

/** The page holding a native message id (as `#message-<id>` anchors and
 *  citations name it); -1 when no page does. */
export function pageIndexOfMessage(pages: readonly LessonPage[], sourceMessageId: string): number {
	if (!sourceMessageId) return -1;
	return pages.findIndex((page) => page.messageIds.includes(sourceMessageId));
}

/** The outline: consecutive pages of one group form a section. */
export function lessonSections(pages: readonly LessonPage[]): LessonSection[] {
	const sections: LessonSection[] = [];
	for (const page of pages) {
		const last = sections.at(-1);
		if (last && last.key === page.group.key) last.pages.push(page);
		else sections.push({ key: page.group.key, title: page.group.title, pages: [page] });
	}
	return sections;
}
