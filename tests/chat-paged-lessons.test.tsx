/**
 * Paged lessons inside the real Chat (Appearance → Paged lessons): the
 * transcript mounts ONE page, the outline and pager move it, Alt+←/→ step
 * it (never from a typing surface), the top-bar switch saves the setting,
 * and with the setting off — or in a practice session — the transcript is
 * the continuous one, untouched.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import test from "node:test";
import { Chat } from "../components/chat.tsx";
import { KeyboardShortcuts } from "../components/keyboard-shortcuts.tsx";
import { useInteractionLayers, type InteractionLayersController } from "../components/interaction-layers.tsx";
import { AppearanceProvider } from "../components/settings/appearance.tsx";
import { DEFAULT_THEME } from "../src/core/themes.ts";
import type { AppearanceSettings } from "../src/core/settings.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

const stamp = { api: "openai-completions", provider: "fixture", model: "fixture", timestamp: 1, stopReason: "toolUse", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
const quizArgs = (type: "predict" | "check", question: string) => ({ type, nodeId: "roots", question, options: [{ label: "One" }, { label: "Two" }], correctAnswer: "One", explanation: "Because." });
const quizAnswer = (type: "predict" | "check", questionText: string) => ({
	kind: "quiz", tool: "quiz", questionType: type, questionText, options: [{ index: 1, label: "One" }, { index: 2, label: "Two" }],
	dontKnow: false, answers: [{ label: "One", value: "One", index: 1 }], correct: true,
});
const assistant = (id: string, text: string, call?: { id: string; name: string; arguments: unknown }): LhMessage =>
	({ id, role: "assistant", content: [{ type: "text", text }, ...(call ? [{ type: "toolCall", ...call }] : [])], ...stamp }) as never;
const result = (id: string, toolCallId: string, toolName: string, details: unknown): LhMessage =>
	({ id, role: "toolResult", toolCallId, toolName, content: [{ type: "text", text: "ok" }], details, isError: false, timestamp: 2 }) as never;

/** Three pages: [learner + probe] · [prediction + teaching + check] · [reaction]. */
const RECORD: LhMessage[] = [
	{ id: "u1", role: "user", content: "Teach me roots.", timestamp: 1 } as never,
	assistant("a1", "WARMUP-PROSE before the probe.", { id: "c1", name: "probe", arguments: { question: "What is a root?", options: [{ label: "One" }, { label: "Two" }], correctAnswer: "One", explanation: "Because." } }),
	result("r1", "c1", "probe", { ...quizAnswer("check", "What is a root?"), tool: "probe", questionType: undefined }),
	assistant("a2", "## Roots\n\nPREDICTION-PROSE comes first.", { id: "c2", name: "quiz", arguments: quizArgs("predict", "Guess the root.") }),
	result("r2", "c2", "quiz", quizAnswer("predict", "Guess the root.")),
	assistant("a3", "TEACHING-PROSE resolves it.", { id: "c3", name: "quiz", arguments: quizArgs("check", "Now check the root.") }),
	result("r3", "c3", "quiz", quizAnswer("check", "Now check the root.")),
	{ ...assistant("a4", "REACTION-PROSE closes the lesson."), stopReason: "stop" } as never,
];
const PROSE = ["WARMUP-PROSE", "PREDICTION-PROSE", "TEACHING-PROSE", "REACTION-PROSE"] as const;

async function mountChat({ appearance, kind = "teach" }: { appearance: AppearanceSettings | undefined; kind?: "teach" | "practice" }) {
	let controller!: InteractionLayersController;
	const writes: AppearanceSettings[] = [];
	function Session() {
		controller = useInteractionLayers();
		return <AppearanceProvider initialAppearance={appearance} initialTheme={DEFAULT_THEME}><KeyboardShortcuts /><Chat chatId="one" title="Paged fixture" kind={kind} initialMessages={RECORD} /></AppearanceProvider>;
	}
	// linkedom has no layout: fixed geometry, and answered cards never near a viewport.
	const observers = ["ResizeObserver", "IntersectionObserver"].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
	for (const [name] of observers) Object.assign(globalThis, { [name]: class { observe() {} unobserve() {} disconnect() {} } });
	const fixture = await mountPluginChrome({ activate() {} }, <Session />, {
		pathname: "/chat/one",
		prepareDom(dom) {
			const prototype = dom.window.HTMLElement.prototype;
			const saved = [[dom.window, "location"], [dom.window, "localStorage"], [prototype, "getAnimations"], [prototype, "offsetWidth"]]
				.map(([object, key]) => ({ object: object as object, key: key as string, descriptor: Object.getOwnPropertyDescriptor(object, key as string) }));
			const values = new Map<string, string>();
			Object.defineProperty(dom.window, "location", { configurable: true, value: new URL("http://fixture/chat/one") });
			Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) } });
			Object.defineProperty(prototype, "getAnimations", { configurable: true, value: () => [] });
			Object.defineProperty(prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
			return () => { for (const { object, key, descriptor } of saved) { if (descriptor) Object.defineProperty(object, key, descriptor); else Reflect.deleteProperty(object, key); } };
		},
		fetch: async (input, init) => {
			const url = String(input);
			if (init?.method === "PUT" && url === "/api/settings/appearance") {
				const body = JSON.parse(String(init.body)) as AppearanceSettings;
				writes.push(body);
				return Response.json({ settings: { version: 1, appearance: body } });
			}
			assert.equal(init?.method ?? "GET", "GET", `no writes but the appearance save: ${init?.method} ${url}`);
			if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
			if (url === "/api/chats/one") return Response.json({ id: "one", messages: RECORD });
			if (url === "/api/chats/one/side-chats") return Response.json({ threads: [] });
			if (url === "/api/jobs?chatId=one") return Response.json({ jobs: [], turnInFlight: false });
			if (url === "/api/themes") return Response.json({ themes: [DEFAULT_THEME] });
			return Response.json({});
		},
	});
	const { document } = fixture;
	const transcript = () => document.querySelector("[data-session-find-root]")!.textContent ?? "";
	return {
		...fixture, writes,
		shown: () => PROSE.filter((marker) => transcript().includes(marker)),
		position: () => document.querySelector('[data-testid="lesson-position"]')?.textContent ?? null,
		rows: () => Array.from(document.querySelectorAll<HTMLElement>('[data-testid="lesson-outline-row"]')),
		/** The fixture's session area measures narrow: the outline is a rail
		 *  whose button floats it over the transcript. */
		async openOutline() {
			assert.equal(document.querySelector('[data-testid="lesson-outline"]'), null, "narrow: folded to the rail");
			await fixture.click(document.querySelector<HTMLElement>('[data-testid="lesson-outline-open"]')!);
		},
		/** A real keydown through the app's dispatcher, from `target`. */
		async key(key: string, target: Element = document.body) {
			const event = Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key, code: key, altKey: true });
			await act(async () => { controller.captureKeyDown(event as unknown as KeyboardEvent); target.dispatchEvent(event); });
			return event.defaultPrevented;
		},
		async done() {
			await fixture.close();
			for (const [name, descriptor] of observers) { if (descriptor) Object.defineProperty(globalThis, name, descriptor); else Reflect.deleteProperty(globalThis, name); }
		},
	};
}

test("paged: one page is mounted; the outline, the pager and Alt+arrows move it; acting chrome stays on the live page", async () => {
	const chat = await mountChat({ appearance: { pagedLessons: true } });
	try {
		const { document } = chat;
		// Following: the last page, and only it.
		assert.deepEqual(chat.shown(), ["REACTION-PROSE"]);
		assert.equal(chat.position(), "Step 3 of 3");
		assert.equal(document.querySelector('[data-testid="lesson-current"]'), null);
		await chat.openOutline();
		assert.deepEqual(chat.rows().map((row) => row.textContent), ["1What is a root?", "2Roots", "3REACTION-PROSE closes the lesson."]);
		assert.deepEqual(Array.from(document.querySelectorAll('[data-testid="lesson-outline-section"] h3')).map((h) => h.textContent), ["Assessment", "Lesson"]);
		assert.deepEqual(chat.rows().map((row) => row.getAttribute("aria-current")), [null, null, "step"]);
		assert.equal(document.querySelectorAll("[data-older-transcript-row]").length, 0, "no deferred rows: a page is small");
		assert.equal(document.querySelector('[data-testid="lesson-view-pages"]')!.getAttribute("aria-pressed"), "true");

		// The outline: page 1 holds the learner's message, the warm-up and its answered probe.
		await chat.click(chat.rows()[0]!);
		assert.equal(document.querySelector('[data-testid="lesson-outline"]'), null, "picking a step closes the floating outline");
		assert.deepEqual(chat.shown(), ["WARMUP-PROSE"]);
		assert.equal(chat.position(), "Step 1 of 3");
		assert.ok(document.querySelector('[data-testid="user-message"]'));
		assert.equal(document.querySelectorAll('[data-testid="answered-card"]').length, 1);
		assert.ok(document.querySelector('[data-testid="lesson-current"]'), "an earlier page offers the way back");
		assert.equal(document.querySelector('[data-testid="lesson-previous"]')!.hasAttribute("disabled"), true);
		assert.ok(document.querySelector('[data-testid="composer"]'), "the dock stays mounted on every page");

		// Alt+→: the prediction, the teaching and the check are ONE page.
		assert.equal(await chat.key("ArrowRight"), true, "the chord is claimed while pages show");
		assert.deepEqual(chat.shown(), ["PREDICTION-PROSE", "TEACHING-PROSE"]);
		assert.equal(chat.position(), "Step 2 of 3");
		assert.equal(document.querySelectorAll('[data-testid="answered-card"]').length, 2);
		assert.equal(document.querySelector('[data-testid="user-message"]'), null);
		await chat.openOutline();
		assert.deepEqual(chat.rows().map((row) => row.getAttribute("aria-current")), [null, "step", null]);
		await chat.click(document.querySelector<HTMLElement>('[data-testid="lesson-outline-close"]')!);

		// From a typing surface the chord stays the field's (word-wise caret).
		const composer = document.querySelector<HTMLElement>('[data-testid="composer"] [data-file-path-input]')!;
		assert.ok(composer);
		assert.equal(await chat.key("ArrowLeft", composer), false);
		assert.equal(chat.position(), "Step 2 of 3");

		// Alt+← twice, then the pager's Next and "Go to current step".
		await chat.key("ArrowLeft");
		await chat.key("ArrowLeft");
		assert.equal(chat.position(), "Step 1 of 3", "stops at the first page");
		await chat.click(document.querySelector<HTMLElement>('[data-testid="lesson-next"]')!);
		assert.equal(chat.position(), "Step 2 of 3");
		await chat.click(document.querySelector<HTMLElement>('[data-testid="lesson-previous"]')!);
		await chat.click(document.querySelector<HTMLElement>('[data-testid="lesson-current"]')!);
		assert.deepEqual(chat.shown(), ["REACTION-PROSE"]);
		assert.equal(chat.position(), "Step 3 of 3");
		assert.equal(document.querySelector('[data-testid="lesson-next"]')!.hasAttribute("disabled"), true);
	} finally {
		await chat.done();
	}
});

test("the top-bar switch saves the appearance section and swaps the view both ways", async () => {
	const chat = await mountChat({ appearance: { proseFontSize: 18 } });
	try {
		const { document } = chat;
		// Off (the factory default): the continuous transcript, no page chrome.
		assert.deepEqual(chat.shown(), [...PROSE]);
		for (const testid of ["lesson-pager", "lesson-outline", "lesson-outline-rail"]) assert.equal(document.querySelector(`[data-testid="${testid}"]`), null, testid);
		assert.equal(document.querySelector('[data-testid="lesson-view-continuous"]')!.getAttribute("aria-pressed"), "true");
		assert.equal(await chat.key("ArrowLeft"), false, "Alt+arrows are not claimed in the continuous view");

		await chat.click(document.querySelector<HTMLElement>('[data-testid="lesson-view-pages"]')!);
		assert.deepEqual(chat.writes, [{ proseFontSize: 18, pagedLessons: true }], "the whole section, like the Settings dialog");
		assert.deepEqual(chat.shown(), ["REACTION-PROSE"]);
		assert.equal(chat.position(), "Step 3 of 3");
		assert.ok(document.querySelector('[data-testid="lesson-outline-rail"]'));

		await chat.click(document.querySelector<HTMLElement>('[data-testid="lesson-view-continuous"]')!);
		assert.deepEqual(chat.writes.at(-1), { proseFontSize: 18, pagedLessons: false });
		assert.deepEqual(chat.shown(), [...PROSE]);
		assert.equal(document.querySelector('[data-testid="lesson-pager"]'), null);
	} finally {
		await chat.done();
	}
});

test("practice sessions are never paged, whatever the setting", async () => {
	const chat = await mountChat({ appearance: { pagedLessons: true }, kind: "practice" });
	try {
		const { document } = chat;
		assert.deepEqual(chat.shown(), [...PROSE]);
		for (const testid of ["lesson-pager", "lesson-outline", "lesson-outline-rail", "lesson-view-toggle"]) assert.equal(document.querySelector(`[data-testid="${testid}"]`), null, testid);
	} finally {
		await chat.done();
	}
});
