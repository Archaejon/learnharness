/**
 * The Paged lessons appearance setting (Settings → Appearance): factory OFF,
 * strict on save, lenient on read, a behavior switch (no stylesheet
 * variable), its Appearance row — and the two keymap actions the paged view
 * answers.
 */
import React, { act } from "react";
import assert from "node:assert/strict";
import { it } from "node:test";
import { parseHTML } from "linkedom";
import {
	actionForBinding,
	bindingForAction,
	DEFAULT_THEME,
	FACTORY_SETTINGS,
	KEYBOARD_ACTIONS,
	kbdEventForAction,
	resolveSettings,
	sanitizeUserSettings,
	type AppearanceSettings,
} from "../src/core/index.ts";
import { parseAppearanceSettingsBody } from "../src/server/settings-body.ts";
import { AppearanceProvider, appearanceVars, resolveAppearance, useAppearance } from "../components/settings/appearance.tsx";
import { AppearanceSection } from "../components/settings/appearance-section.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";

(globalThis as Record<string, unknown>).React = React;

it("factory: paged lessons OFF — the continuous transcript unless the learner opts in", () => {
	assert.equal(FACTORY_SETTINGS.appearance.pagedLessons, false);
	for (const appearance of [undefined, {}, { proseFontSize: 20 }, { adaptiveQuestions: false }]) {
		assert.equal(resolveSettings({ version: 1, appearance }).appearance.pagedLessons, false);
		assert.equal(resolveAppearance(appearance).pagedLessons, false);
	}
	assert.equal(resolveSettings(null).appearance.pagedLessons, false);
});

it("both values round-trip through parse, sanitize and resolve", () => {
	for (const pagedLessons of [true, false]) {
		const appearance = { transcriptMaxWidth: 64, pagedLessons };
		const parsed = parseAppearanceSettingsBody(appearance);
		assert.ok(parsed.ok);
		assert.deepEqual(parsed.settings, appearance);
		const record = sanitizeUserSettings({ version: 1, appearance });
		assert.deepEqual(record?.appearance, appearance);
		assert.equal(resolveSettings(record).appearance.pagedLessons, pagedLessons);
		assert.equal(resolveAppearance(record?.appearance).pagedLessons, pagedLessons);
	}
	// Absent stays absent: a write that omits it does not pin the default.
	const parsed = parseAppearanceSettingsBody({ proseFontSize: 18 });
	assert.ok(parsed.ok);
	assert.equal("pagedLessons" in parsed.settings, false);
});

it("non-booleans are rejected on save and dropped on read (= off)", () => {
	for (const value of [null, "true", "false", 0, 1, [], {}]) {
		const parsed = parseAppearanceSettingsBody({ pagedLessons: value });
		assert.equal(parsed.ok, false, JSON.stringify(value));
		if (!parsed.ok) assert.equal(parsed.error, "pagedLessons must be a boolean");
		const record = sanitizeUserSettings({ version: 1, appearance: { pagedLessons: value, proseFontSize: 20 } });
		assert.deepEqual(record?.appearance, { proseFontSize: 20 });
		assert.equal(resolveSettings(record).appearance.pagedLessons, false);
	}
});

it("paged lessons is behavior, not a stylesheet variable", () => {
	const off = appearanceVars(resolveAppearance(undefined), DEFAULT_THEME);
	assert.deepEqual(appearanceVars(resolveAppearance({ pagedLessons: true }), DEFAULT_THEME), off);
});

it("the keymap carries the two paging actions on Alt+←/→ (chat scope, rebindable)", () => {
	assert.equal(actionForBinding("alt+arrowleft"), "lesson-prev-page");
	assert.equal(actionForBinding("alt+arrowright"), "lesson-next-page");
	assert.equal(bindingForAction("lesson-prev-page"), "alt+arrowleft");
	assert.equal(bindingForAction("lesson-next-page"), "alt+arrowright");
	assert.equal(kbdEventForAction("lesson-prev-page"), "lh:kbd-lesson-prev-page");
	assert.equal(kbdEventForAction("lesson-next-page"), "lh:kbd-lesson-next-page");
	for (const id of ["lesson-prev-page", "lesson-next-page"]) {
		const def = KEYBOARD_ACTIONS.find((action) => action.id === id)!;
		assert.equal(def.scope, "chat");
		assert.notEqual(def.displayOnly, true, "dispatched from the registry, so Settings → Keyboard can rebind it");
	}
	// The retired Alt session cycle stays retired: only the horizontal arrows bind.
	assert.equal(actionForBinding("alt+arrowup") ?? null, null);
	assert.equal(actionForBinding("alt+arrowdown") ?? null, null);
});

it("Appearance row: labelled, described, and the toggle writes pagedLessons onto the section", async () => {
	const dom = parseHTML(`<!doctype html><html><body><div id="root"></div></body></html>`);
	const { document } = dom;
	const previous = new Map<string, PropertyDescriptor | undefined>();
	const globals = globalThis as Record<string, unknown>;
	for (const [key, value] of Object.entries({
		window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
		IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async () => Response.json({ themes: [DEFAULT_THEME] }),
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.getElementById("root")!);
	const writes: AppearanceSettings[] = [];
	function Panel() {
		const { delta, onAppearanceChange } = useAppearance();
		return <AppearanceSection appearance={delta} onSectionChange={next => { writes.push(next); onAppearanceChange(next); return true; }} />;
	}
	const toggle = () => document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Paged lessons"]')!;
	try {
		await act(async () => root.render(<InteractionLayersProvider><AppearanceProvider initialAppearance={{ proseFontSize: 20 }} initialTheme={DEFAULT_THEME}><Panel /></AppearanceProvider></InteractionLayersProvider>));
		const row = document.querySelector('[data-testid="row-paged-lessons"]')!;
		assert.ok(row.contains(toggle()));
		assert.match(row.textContent!, /^Paged lessons/);
		assert.match(row.textContent!, /Show teaching sessions one step per page, with an outline, instead of one continuous transcript\./);
		assert.equal(toggle().getAttribute("aria-checked"), "false");
		await act(async () => toggle().click());
		assert.deepEqual(writes.at(-1), { proseFontSize: 20, pagedLessons: true });
		assert.equal(toggle().getAttribute("aria-checked"), "true");
		await act(async () => toggle().click());
		assert.deepEqual(writes.at(-1), { proseFontSize: 20, pagedLessons: false });
		assert.equal(toggle().getAttribute("aria-checked"), "false");
		// The neighbouring toggle keeps its own key (no cross-write).
		await act(async () => document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Adapt question layout"]')!.click());
		assert.deepEqual(writes.at(-1), { proseFontSize: 20, pagedLessons: false, adaptiveQuestions: false });
	} finally {
		await act(async () => root.unmount());
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete globals[key];
		}
	}
});
