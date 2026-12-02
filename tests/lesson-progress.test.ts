import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { lessonProgress, lessonProgressLabel } from "../src/core/lesson-progress.ts";
import type { PlanTree } from "../src/core/contracts/plan.ts";

const tree: PlanTree = { version: 1, edges: [], nodes: [{ id: "a", title: "First" }, { id: "b", title: "Second" }, { id: "c", title: "Third" }] };
const probeDone = { type: "tool-probe_done", state: "output-available", input: {}, output: { ok: true } };
const quiz = (nodeId: string, answered: boolean, type = "check") => ({ type: "tool-quiz", state: answered ? "output-available" : "input-available", input: { nodeId, type, question: "?" } });
const msg = (...parts: object[]) => ({ parts: parts as { type: string }[] });

describe("lessonProgress", () => {
	it("has no topics before the lesson map exists", () => {
		const progress = lessonProgress([msg({ type: "text" })], null);
		assert.equal(progress.total, 0);
		assert.equal(progress.percent, 0);
		assert.equal(lessonProgressLabel(progress), "Warm-up");
	});

	it("a prediction marks the topic current, an answered check marks it done", () => {
		const predicted = lessonProgress([msg(probeDone, quiz("a", true, "predict"))], tree);
		assert.deepEqual(predicted.topics.map((t) => t.status), ["current", "upcoming", "upcoming"]);
		assert.equal(predicted.percent, 0);
		const asked = lessonProgress([msg(probeDone, quiz("a", true, "predict"), quiz("a", false))], tree);
		assert.equal(asked.done, 0);
		assert.equal(asked.current?.id, "a");
		const checked = lessonProgress([msg(probeDone, quiz("a", true, "predict"), quiz("a", true))], tree);
		assert.deepEqual(checked.topics.map((t) => t.status), ["done", "upcoming", "upcoming"]);
		assert.equal(checked.percent, 33);
		assert.equal(checked.current, null);
		assert.equal(lessonProgressLabel(checked), "33% · 1 of 3 topics done · 2 left");
	});

	it("a topic the teacher moved on from is done; a revisited one is current again until checked", () => {
		const moved = lessonProgress([msg(probeDone, quiz("a", true, "predict"), quiz("b", false))], tree);
		assert.deepEqual(moved.topics.map((t) => t.status), ["done", "current", "upcoming"]);
		const back = lessonProgress([msg(probeDone, quiz("a", true, "predict"), quiz("b", true), quiz("a", false, "predict"))], tree);
		assert.deepEqual(back.topics.map((t) => t.status), ["current", "done", "upcoming"]);
	});

	it("ignores unknown nodes and failed calls; every topic checked is 100%", () => {
		const noise = lessonProgress([msg(probeDone, quiz("zzz", true), { ...quiz("a", true), state: "output-error" })], tree);
		assert.equal(noise.done, 0);
		assert.equal(noise.current, null);
		const all = lessonProgress([msg(probeDone, quiz("a", true), quiz("b", true), quiz("c", true))], tree);
		assert.equal(all.percent, 100);
		assert.equal(lessonProgressLabel(all), "3 of 3 topics done");
	});

	it("a plugin's lesson_complete tool finishes the lesson whatever was reached", () => {
		const complete = { type: "tool-course_lesson_complete", state: "output-available", input: {}, output: {} };
		const progress = lessonProgress([msg(probeDone, quiz("a", true), complete)], tree);
		assert.equal(progress.complete, true);
		assert.equal(progress.percent, 100);
		assert.equal(lessonProgressLabel(progress), "Lesson complete");
		const failed = lessonProgress([msg(probeDone, quiz("a", true), { ...complete, state: "output-error" })], tree);
		assert.equal(failed.complete, false);
	});
});
