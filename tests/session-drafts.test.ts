/** What a reload keeps per session (components/session-drafts.ts) and the
 *  session model's use of it for the pending question's half-filled answer. */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { readComposerDraft, readLessonPage, readQuestionDrafts, writeComposerDraft, writeLessonPage, writeQuestionDrafts } from "../components/session-drafts.ts";
import type { QuestionDraft } from "../src/core/index.ts";

let store: Map<string, string>;
let previous: PropertyDescriptor | undefined;
beforeEach(() => {
	store = new Map();
	previous = Object.getOwnPropertyDescriptor(globalThis, "window");
	Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: {
		get length() { return store.size; },
		key: (index: number) => [...store.keys()][index] ?? null,
		getItem: (key: string) => store.get(key) ?? null,
		setItem: (key: string, value: string) => { store.set(key, value); },
		removeItem: (key: string) => { store.delete(key); },
	} } });
});
afterEach(() => {
	if (previous) Object.defineProperty(globalThis, "window", previous);
	else delete (globalThis as { window?: unknown }).window;
});

const draft = (): QuestionDraft => ({
	form: { selection: { selected: new Set([2]), otherSelected: false, dontKnow: false }, thinking: "because of the ending", other: "", text: "", confidenceIndex: 3 },
	readingThinking: "aloud",
});

describe("session drafts", () => {
	it("round-trips a question draft, including the selection set", () => {
		writeQuestionDrafts("chat_a", new Map([["q1", draft()]]));
		const read = readQuestionDrafts("chat_a").get("q1")!;
		assert.deepEqual([...read.form!.selection.selected], [2]);
		assert.equal(read.form!.thinking, "because of the ending");
		assert.equal(read.form!.confidenceIndex, 3);
		assert.equal(read.readingThinking, "aloud");
		assert.equal(readQuestionDrafts("chat_b").size, 0, "drafts are per session");
	});

	it("keeps the parts independent and removes the entry when nothing is left", () => {
		writeComposerDraft("chat_a", "half a question");
		writeLessonPage("chat_a", { pageId: "m4", index: 3 });
		writeQuestionDrafts("chat_a", new Map([["q1", draft()]]));
		writeQuestionDrafts("chat_a", new Map());
		assert.equal(readComposerDraft("chat_a"), "half a question");
		assert.deepEqual(readLessonPage("chat_a"), { pageId: "m4", index: 3 });
		writeComposerDraft("chat_a", "   ");
		writeLessonPage("chat_a", null);
		assert.equal(store.size, 0);
	});

	it("survives unreadable or missing storage", () => {
		store.set("lh:session-view:chat_a", "{not json");
		assert.equal(readComposerDraft("chat_a"), "");
		assert.equal(readLessonPage("chat_a"), null);
		assert.equal(readQuestionDrafts("chat_a").size, 0);
		delete (globalThis as { window?: unknown }).window;
		writeComposerDraft("chat_a", "x");
		assert.equal(readComposerDraft("chat_a"), "");
	});
});
