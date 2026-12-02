/**
 * LESSON PROGRESS: how far a teaching session is through its own plan map.
 *
 * Derived from the transcript at read time, like plan statuses (contracts/
 * plan.ts): nothing is stored. A topic (plan node) counts as DONE when
 * - a tagged check on it has been answered (a prediction does not count:
 *   it is asked before the teaching), or
 * - the teacher has moved on from it to another topic, or
 * - the lesson was completed (a plugin's `*_lesson_complete` tool succeeded).
 * The topic of the most recent tagged question is CURRENT until it is done.
 *
 * Works on view messages or on native-record parts: only part type, state
 * and input are read.
 */

import type { PlanTree } from "./contracts/plan.ts";
import { phaseAt3, type Phase3 } from "./phases.ts";
import { posedPluginQuestionOfPart } from "./tool-parts.ts";

export type LessonTopicStatus = "done" | "current" | "upcoming";

export interface LessonTopic {
	id: string;
	title: string;
	status: LessonTopicStatus;
}

export interface LessonProgress {
	phase: Phase3;
	/** Topics in map order; empty until the lesson map exists. */
	topics: LessonTopic[];
	total: number;
	done: number;
	/** Whole percent of topics done; 0 until the map exists. */
	percent: number;
	/** The topic being worked on, when it is not done yet. */
	current: LessonTopic | null;
	/** A plugin reported the lesson as finished. */
	complete: boolean;
}

interface ProgressPart {
	type: string;
	state?: string;
	input?: unknown;
	output?: unknown;
	pluginQuestion?: unknown;
}
interface ProgressMessage {
	parts: ReadonlyArray<ProgressPart>;
}

/** The convention a plugin uses to say "this lesson is over". */
const COMPLETE_TOOL = /^tool-[a-z0-9_]*lesson_complete$/;

function teachQuestionInput(part: ProgressPart): { nodeId?: unknown; type?: unknown } | null {
	if (part.pluginQuestion !== undefined) {
		const snapshot = posedPluginQuestionOfPart(part);
		return snapshot?.variant === "teach" && snapshot.input && typeof snapshot.input === "object" ? (snapshot.input as { nodeId?: unknown; type?: unknown }) : null;
	}
	if (part.type !== "tool-quiz" && part.type !== "tool-explain") return null;
	return part.input && typeof part.input === "object" ? (part.input as { nodeId?: unknown; type?: unknown }) : null;
}

export function lessonProgress(messages: readonly ProgressMessage[], tree: PlanTree | null | undefined): LessonProgress {
	const phase = phaseAt3(messages);
	const nodes = tree?.nodes ?? [];
	const ids = new Set(nodes.map((node) => node.id));
	const checked = new Set<string>();
	const left = new Set<string>();
	let currentId: string | null = null;
	let complete = false;
	for (const message of messages) {
		for (const part of message.parts) {
			if (COMPLETE_TOOL.test(part.type)) {
				if (part.state === "output-available" && (part.output as { ok?: unknown } | undefined)?.ok !== false) complete = true;
				continue;
			}
			const input = teachQuestionInput(part);
			if (!input || part.state === "output-error") continue;
			const nodeId = input.nodeId;
			if (typeof nodeId !== "string" || !ids.has(nodeId)) continue;
			if (currentId !== null && currentId !== nodeId) left.add(currentId);
			currentId = nodeId;
			if (part.state === "output-available" && input.type !== "predict") checked.add(nodeId);
		}
	}
	const topics = nodes.map((node): LessonTopic => ({
		id: node.id,
		title: node.title || node.id,
		status: complete || checked.has(node.id) || (left.has(node.id) && node.id !== currentId) ? "done" : node.id === currentId ? "current" : "upcoming",
	}));
	const done = topics.filter((topic) => topic.status === "done").length;
	return {
		phase,
		topics,
		total: topics.length,
		done,
		percent: topics.length > 0 ? Math.round((done / topics.length) * 100) : complete ? 100 : 0,
		current: topics.find((topic) => topic.status === "current") ?? null,
		complete,
	};
}

/** One line for the learner: where the lesson stands and how much is left. */
export function lessonProgressLabel(progress: LessonProgress): string {
	if (progress.complete) return "Lesson complete";
	if (progress.total === 0) return progress.phase === "probe" ? "Warm-up" : "Planning the lesson";
	const left = progress.total - progress.done;
	if (left === 0) return `${progress.total} of ${progress.total} topics done`;
	return `${progress.percent}% · ${progress.done} of ${progress.total} topics done · ${left} left`;
}
