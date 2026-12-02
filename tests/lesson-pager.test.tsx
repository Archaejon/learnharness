/**
 * Paged lessons — the session's page chrome (components/lesson-pager.tsx):
 * the navigation state (follow vs pinned), the pager bar, the outline
 * (sections, numbering, done/live marks, the active row), the folded rail
 * with its remembered choice, the floating outline on narrow sessions, and
 * the Pages | Continuous switch with its save.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import {
	activeLessonPage,
	LESSON_OUTLINE_NARROW_PX,
	LessonOutline,
	LessonOutlinePanel,
	LessonOutlineRail,
	lessonNavFor,
	lessonPageComplete,
	LessonPagerBar,
	LessonProgressStrip,
	LessonViewToggle,
	useLessonNavigation,
	useNarrowContainer,
	usePagedLessonsSetting,
	type LessonNavigation,
} from "../components/lesson-pager.tsx";
import { AppearanceProvider, useAppearance } from "../components/settings/appearance.tsx";
import { SETTINGS_SAVED_EVENT } from "../components/settings-signal.ts";
import { DEFAULT_THEME, lessonProgress, type AppearanceSettings, type LessonPage } from "../src/core/index.ts";

// ─── fixtures ────────────────────────────────────────────────────────────────

function page(index: number, group: [string, string], title: string, extra: Partial<LessonPage> = {}): LessonPage {
	return {
		id: `p${index + 1}`, index, group: { key: group[0], title: group[1] }, title,
		slices: [{ messageIndex: index, messageId: `m${index}`, startPart: 0, endPart: 1 }],
		messageIds: [`m${index}`], hasPending: false, answered: 0, questions: 0, ...extra,
	};
}
const ASSESS: [string, string] = ["assessment", "Assessment"];
const ROOTS: [string, string] = ["node:roots", "Roots & patterns"];
const MARKERS: [string, string] = ["node:markers", "Person markers"];
const PAGES: LessonPage[] = [
	page(0, ASSESS, "What is a root?", { questions: 1, answered: 1 }),
	page(1, ASSESS, "The assessment is over"),
	page(2, ROOTS, "Resolving your prediction", { questions: 2, answered: 2 }),
	page(3, MARKERS, "Person markers", { questions: 2, answered: 1 }),
	page(4, ROOTS, "Roots again", { questions: 1, answered: 0, hasPending: true }),
];

// ─── DOM harness (linkedom) ──────────────────────────────────────────────────

interface Harness { document: Document; window: Window & typeof globalThis; root: Root; restore: () => void; store: Map<string, string> }
let mounted: Harness | null = null;

function mount(extra: Record<string, unknown> = {}): Harness {
	const dom = parseHTML(`<!doctype html><html><body><div id="root"></div></body></html>`);
	const store = new Map<string, string>();
	const localStorage = {
		getItem: (key: string) => store.get(key) ?? null,
		setItem: (key: string, value: string) => { store.set(key, value); },
		removeItem: (key: string) => { store.delete(key); },
	};
	Object.defineProperty(dom.window, "localStorage", { configurable: true, value: localStorage });
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({
		window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
		// The app dispatches window events it constructs from the globals.
		CustomEvent: dom.window.CustomEvent, Event: dom.window.Event,
		IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async () => Response.json({ themes: [DEFAULT_THEME] }),
		...extra,
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const root = createRoot(dom.document.getElementById("root")!);
	mounted = {
		document: dom.document as unknown as Document, window: dom.window as unknown as Window & typeof globalThis, root, store,
		restore: () => {
			for (const [key, descriptor] of previous) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else delete (globalThis as Record<string, unknown>)[key];
			}
		},
	};
	return mounted;
}
afterEach(async () => {
	if (!mounted) return;
	const harness = mounted;
	mounted = null;
	await act(async () => harness.root.unmount());
	harness.restore();
});
const click = (element: Element | null | undefined) => act(async () => { (element as HTMLElement).click(); });
const all = (harness: Harness, selector: string) => Array.from(harness.document.querySelectorAll<HTMLElement>(selector));

// ─── navigation state ────────────────────────────────────────────────────────

describe("lesson navigation (follow vs pinned)", () => {
	it("following shows the last page; a pin holds its page by id as pages append", () => {
		assert.equal(activeLessonPage([], { follow: true }), -1);
		assert.equal(activeLessonPage(PAGES, { follow: true }), 4);
		const pinned = lessonNavFor(PAGES, 2);
		assert.deepEqual(pinned, { follow: false, pageId: "p3", index: 2 });
		assert.equal(activeLessonPage(PAGES, pinned), 2);
		// A page inserted before it (ids are stable, indices are not): still p3.
		const shifted = [page(0, ASSESS, "New first"), ...PAGES.map((p) => ({ ...p, index: p.index + 1 }))];
		assert.equal(activeLessonPage(shifted, pinned), 3);
		// The id left the list: fall back to the remembered index, clamped.
		assert.equal(activeLessonPage(PAGES.slice(0, 2), pinned), 1);
		assert.equal(activeLessonPage(PAGES, { follow: false, pageId: "gone", index: 1 }), 1);
	});

	it("landing on the last page IS following; out-of-range targets clamp", () => {
		assert.deepEqual(lessonNavFor(PAGES, 4), { follow: true });
		assert.deepEqual(lessonNavFor(PAGES, 99), { follow: true });
		assert.deepEqual(lessonNavFor(PAGES, -3), { follow: false, pageId: "p1", index: 0 });
		assert.deepEqual(lessonNavFor(PAGES.slice(0, 1), 0), { follow: true });
	});

	it("the hook: follows new pages, pins on goTo, steps relatively, reveals by message id", async () => {
		const harness = mount();
		let nav!: LessonNavigation;
		function Probe({ pages }: { pages: LessonPage[] }) {
			nav = useLessonNavigation(pages);
			return null;
		}
		await act(async () => harness.root.render(<Probe pages={PAGES.slice(0, 3)} />));
		assert.deepEqual([nav.activeIndex, nav.onLast, nav.following, nav.activePage?.id], [2, true, true, "p3"]);
		// Following: an appended page becomes the active one on its own.
		await act(async () => harness.root.render(<Probe pages={PAGES.slice(0, 4)} />));
		assert.deepEqual([nav.activeIndex, nav.onLast], [3, true]);
		// Pinned: appends no longer move the view.
		await act(async () => nav.goTo(1));
		assert.deepEqual([nav.activeIndex, nav.onLast, nav.following], [1, false, false]);
		await act(async () => harness.root.render(<Probe pages={PAGES} />));
		assert.deepEqual([nav.activeIndex, nav.onLast, nav.activePage?.id], [1, false, "p2"]);
		// Two steps in one batch move two pages (no render lands between them).
		await act(async () => { nav.step(1); nav.step(1); });
		assert.equal(nav.activeIndex, 3);
		await act(async () => { nav.step(-1); nav.step(-1); nav.step(-1); nav.step(-1); nav.step(-1); });
		assert.equal(nav.activeIndex, 0, "stepping stops at the first page");
		// Reveal: a message's page; unknown ids change nothing.
		let found = false;
		await act(async () => { found = nav.reveal("m3"); });
		assert.deepEqual([found, nav.activeIndex, nav.following], [true, 3, false]);
		await act(async () => { found = nav.reveal("nope"); });
		assert.deepEqual([found, nav.activeIndex], [false, 3]);
		// Stepping onto the last page, revealing a message on it, or followLive all resume following.
		await act(async () => nav.step(1));
		assert.deepEqual([nav.activeIndex, nav.following], [4, true]);
		await act(async () => nav.goTo(0));
		await act(async () => { nav.reveal("m4"); });
		assert.equal(nav.following, true);
		await act(async () => nav.goTo(0));
		await act(async () => nav.followLive());
		assert.deepEqual([nav.activeIndex, nav.following], [4, true]);
		// No pages at all: nothing active, nothing throws.
		await act(async () => harness.root.render(<Probe pages={[]} />));
		await act(async () => { nav.step(1); nav.goTo(3); });
		assert.deepEqual([nav.activeIndex, nav.activePage], [-1, undefined]);
	});
});

// ─── the pager bar ───────────────────────────────────────────────────────────

describe("LessonPagerBar", () => {
	const bar = (index: number, count = 5) => {
		const dom = parseHTML(`<div id="r">${renderToStaticMarkup(<LessonPagerBar index={index} count={count} onGoTo={() => {}} onCurrent={() => {}} />)}</div>`);
		return dom.document.getElementById("r")!;
	};

	it("shows Step N of M; Previous/Next disable at the ends; no 'current step' on the last page", () => {
		const middle = bar(2);
		assert.equal(middle.querySelector('[data-testid="lesson-position"]')!.textContent, "Step 3 of 5");
		assert.equal(middle.querySelector('[data-testid="lesson-previous"]')!.hasAttribute("disabled"), false);
		assert.equal(middle.querySelector('[data-testid="lesson-next"]')!.hasAttribute("disabled"), false);
		assert.match(middle.querySelector('[data-testid="lesson-current"]')!.textContent!, /Go to current step/);
		const first = bar(0);
		assert.equal(first.querySelector('[data-testid="lesson-previous"]')!.hasAttribute("disabled"), true);
		assert.ok(first.querySelector('[data-testid="lesson-current"]'));
		const last = bar(4);
		assert.equal(last.querySelector('[data-testid="lesson-next"]')!.hasAttribute("disabled"), true);
		assert.equal(last.querySelector('[data-testid="lesson-current"]'), null);
		assert.equal(last.querySelector('[data-testid="lesson-position"]')!.textContent, "Step 5 of 5");
	});

	it("is chrome, not lesson text: excluded from session Find; renders nothing without pages", () => {
		assert.ok(bar(1).querySelector('[data-testid="lesson-pager"]')!.hasAttribute("data-session-find-exclude"));
		assert.equal(renderToStaticMarkup(<LessonPagerBar index={-1} count={0} onGoTo={() => {}} onCurrent={() => {}} />), "");
	});

	it("buttons navigate relative to the shown page", async () => {
		const harness = mount();
		const calls: (number | "current")[] = [];
		await act(async () => harness.root.render(<LessonPagerBar index={2} count={5} onGoTo={(i) => calls.push(i)} onCurrent={() => calls.push("current")} />));
		await click(harness.document.querySelector('[data-testid="lesson-previous"]'));
		await click(harness.document.querySelector('[data-testid="lesson-next"]'));
		await click(harness.document.querySelector('[data-testid="lesson-current"]'));
		assert.deepEqual(calls, [1, 3, "current"]);
	});
});

// ─── the outline ─────────────────────────────────────────────────────────────

describe("LessonOutline", () => {
	it("a page is complete only when it has questions and all are answered", () => {
		assert.deepEqual(PAGES.map(lessonPageComplete), [true, false, true, false, false]);
	});

	it("groups consecutive pages under their topic; a revisited topic is a new section", () => {
		const dom = parseHTML(`<div id="r">${renderToStaticMarkup(<LessonOutline pages={PAGES} activeIndex={3} onNavigate={() => {}} onClose={() => {}} />)}</div>`);
		const sections = Array.from(dom.document.querySelectorAll('[data-testid="lesson-outline-section"]'));
		assert.deepEqual(sections.map((s) => [s.querySelector("h3")!.textContent, s.querySelectorAll('[data-testid="lesson-outline-row"]').length]), [
			["Assessment", 2], ["Roots & patterns", 1], ["Person markers", 1], ["Roots & patterns", 1],
		]);
		assert.deepEqual(sections.map((s) => s.getAttribute("data-group")), ["assessment", "node:roots", "node:markers", "node:roots"]);
	});

	it("rows: numbered, titled, one active (aria-current), done marks, the live dot on the last page", () => {
		const dom = parseHTML(`<div id="r">${renderToStaticMarkup(<LessonOutline pages={PAGES} activeIndex={3} onNavigate={() => {}} onClose={() => {}} />)}</div>`);
		const rows = Array.from(dom.document.querySelectorAll('[data-testid="lesson-outline-row"]'));
		assert.deepEqual(rows.map((r) => r.textContent), ["1What is a root?", "2The assessment is over", "3Resolving your prediction", "4Person markers", "5Roots again"]);
		assert.deepEqual(rows.map((r) => r.getAttribute("data-page-id")), ["p1", "p2", "p3", "p4", "p5"]);
		assert.deepEqual(rows.map((r) => r.getAttribute("aria-current")), [null, null, null, "step", null]);
		assert.deepEqual(rows.map((r) => !!r.querySelector('[data-testid="lesson-outline-done"]')), [true, false, true, false, false]);
		assert.deepEqual(rows.map((r) => !!r.querySelector('[data-testid="lesson-outline-live"]')), [false, false, false, false, true]);
		assert.equal(rows[4]!.querySelector('[data-testid="lesson-outline-live"]')!.getAttribute("aria-label"), "Current step, in progress");
		assert.equal(dom.document.querySelector('[data-testid="lesson-outline-position"]')!.textContent, "4/5");
		const outline = dom.document.querySelector('[data-testid="lesson-outline"]')!;
		assert.ok(outline.hasAttribute("data-session-find-exclude"), "outline titles never match session Find");
		assert.equal(outline.hasAttribute("data-overlay"), false);
	});

	it("the last page settled (nothing pending) keeps a quieter live mark, never a done check", () => {
		const settled = PAGES.map((p, i) => i === 4 ? { ...p, hasPending: false, answered: 1 } : p);
		const dom = parseHTML(`<div id="r">${renderToStaticMarkup(<LessonOutline pages={settled} activeIndex={4} onNavigate={() => {}} onClose={() => {}} />)}</div>`);
		const last = Array.from(dom.document.querySelectorAll('[data-testid="lesson-outline-row"]')).at(-1)!;
		assert.equal(last.querySelector('[data-testid="lesson-outline-live"]')!.getAttribute("aria-label"), "Current step");
		assert.equal(last.querySelector('[data-testid="lesson-outline-done"]'), null);
	});

	it("clicking a row navigates to its page; the header button closes", async () => {
		const harness = mount();
		const calls: (number | "close")[] = [];
		await act(async () => harness.root.render(<LessonOutline pages={PAGES} activeIndex={4} onNavigate={(i) => calls.push(i)} onClose={() => calls.push("close")} />));
		const rows = all(harness, '[data-testid="lesson-outline-row"]');
		await click(rows[2]);
		await click(rows[0]);
		await click(harness.document.querySelector('[data-testid="lesson-outline-close"]'));
		assert.deepEqual(calls, [2, 0, "close"]);
	});

	it("the rail shows where the lesson stands and opens the outline", async () => {
		const harness = mount();
		let opened = 0;
		await act(async () => harness.root.render(<LessonOutlineRail activeIndex={2} count={5} onOpen={() => opened++} />));
		const rail = harness.document.querySelector('[data-testid="lesson-outline-rail"]')!;
		assert.match(rail.textContent!, /3.*5/);
		assert.ok(rail.hasAttribute("data-session-find-exclude"));
		await click(harness.document.querySelector('[data-testid="lesson-outline-open"]'));
		assert.equal(opened, 1);
	});
});

// ─── the panel: folded choice, narrow sessions ───────────────────────────────

describe("LessonOutlinePanel", () => {
	it("wide: a column that folds to a rail; the choice is remembered on this device", async () => {
		const harness = mount();
		const calls: number[] = [];
		const render = () => act(async () => harness.root.render(<LessonOutlinePanel pages={PAGES} activeIndex={4} onNavigate={(i) => calls.push(i)} narrow={false} />));
		await render();
		assert.ok(harness.document.querySelector('[data-testid="lesson-outline"]'));
		assert.equal(harness.document.querySelector('[data-testid="lesson-outline-rail"]'), null);
		await click(harness.document.querySelector('[data-testid="lesson-outline-close"]'));
		assert.equal(harness.document.querySelector('[data-testid="lesson-outline"]'), null);
		assert.ok(harness.document.querySelector('[data-testid="lesson-outline-rail"]'));
		assert.equal(harness.store.get("lh:lesson-outline"), "folded");
		await click(harness.document.querySelector('[data-testid="lesson-outline-open"]'));
		assert.ok(harness.document.querySelector('[data-testid="lesson-outline"]'));
		assert.equal(harness.store.get("lh:lesson-outline"), "open");
		// Navigating from the column keeps it open.
		await click(all(harness, '[data-testid="lesson-outline-row"]')[1]);
		assert.deepEqual(calls, [1]);
		assert.ok(harness.document.querySelector('[data-testid="lesson-outline"]'));
	});

	it("a stored 'folded' choice is restored after mount", async () => {
		const harness = mount();
		harness.store.set("lh:lesson-outline", "folded");
		await act(async () => harness.root.render(<LessonOutlinePanel pages={PAGES} activeIndex={0} onNavigate={() => {}} narrow={false} />));
		assert.equal(harness.document.querySelector('[data-testid="lesson-outline"]'), null);
		assert.ok(harness.document.querySelector('[data-testid="lesson-outline-rail"]'));
	});

	it("unavailable storage never breaks the outline (it just is not remembered)", async () => {
		const harness = mount();
		Object.defineProperty(harness.window, "localStorage", { configurable: true, get() { throw new Error("denied"); } });
		await act(async () => harness.root.render(<LessonOutlinePanel pages={PAGES} activeIndex={0} onNavigate={() => {}} narrow={false} />));
		assert.ok(harness.document.querySelector('[data-testid="lesson-outline"]'));
		await click(harness.document.querySelector('[data-testid="lesson-outline-close"]'));
		assert.ok(harness.document.querySelector('[data-testid="lesson-outline-rail"]'));
	});

	it("narrow: a rail whose button floats the outline over the transcript; picking a step closes it", async () => {
		const harness = mount();
		const calls: number[] = [];
		const render = (narrow: boolean) => act(async () => harness.root.render(<LessonOutlinePanel pages={PAGES} activeIndex={4} onNavigate={(i) => calls.push(i)} narrow={narrow} />));
		await render(true);
		assert.ok(harness.document.querySelector('[data-testid="lesson-outline-rail"]'));
		assert.equal(harness.document.querySelector('[data-testid="lesson-outline"]'), null, "never squeezes the transcript");
		await click(harness.document.querySelector('[data-testid="lesson-outline-open"]'));
		const floating = harness.document.querySelector('[data-testid="lesson-outline"]')!;
		assert.ok(floating.hasAttribute("data-overlay"));
		assert.match(floating.getAttribute("class")!, /\babsolute\b/);
		assert.ok(harness.document.querySelector('[data-testid="lesson-outline-rail"]'), "the rail keeps its place under the overlay");
		assert.equal(harness.store.has("lh:lesson-outline"), false, "floating is not the remembered fold");
		await click(all(harness, '[data-testid="lesson-outline-row"]')[2]);
		assert.deepEqual(calls, [2]);
		assert.equal(harness.document.querySelector('[data-testid="lesson-outline"]'), null);
		// The backdrop and Esc close it too.
		await click(harness.document.querySelector('[data-testid="lesson-outline-open"]'));
		await click(harness.document.querySelector('[data-testid="lesson-outline-backdrop"]'));
		assert.equal(harness.document.querySelector('[data-testid="lesson-outline"]'), null);
		await click(harness.document.querySelector('[data-testid="lesson-outline-open"]'));
		await act(async () => {
			// (linkedom ships no KeyboardEvent: a plain keydown event carrying `key`.)
			harness.document.dispatchEvent(Object.assign(new harness.window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Escape" }));
		});
		assert.equal(harness.document.querySelector('[data-testid="lesson-outline"]'), null);
		// Widening drops the overlay state: the column returns on its own terms.
		await click(harness.document.querySelector('[data-testid="lesson-outline-open"]'));
		await render(false);
		assert.equal(harness.document.querySelector('[data-testid="lesson-outline"]')!.hasAttribute("data-overlay"), false);
		await render(true);
		assert.equal(harness.document.querySelector('[data-testid="lesson-outline"]'), null);
	});

	it("useNarrowContainer measures the session area against the threshold and follows resizes", async () => {
		let width = LESSON_OUTLINE_NARROW_PX + 200;
		let notify: (() => void) | undefined;
		const harness = mount({
			ResizeObserver: class { constructor(callback: () => void) { notify = callback; } observe() {} disconnect() { notify = undefined; } },
		});
		Object.defineProperty(harness.window.HTMLElement.prototype, "getBoundingClientRect", { configurable: true, value: () => ({ width }) });
		let narrow: boolean | undefined;
		function Probe({ enabled }: { enabled: boolean }) {
			const ref = React.useRef<HTMLDivElement | null>(null);
			narrow = useNarrowContainer(ref, undefined, enabled);
			return <div ref={ref} />;
		}
		await act(async () => harness.root.render(<Probe enabled />));
		assert.equal(narrow, false);
		width = LESSON_OUTLINE_NARROW_PX - 1;
		await act(async () => notify!());
		assert.equal(narrow, true);
		width = LESSON_OUTLINE_NARROW_PX;
		await act(async () => notify!());
		assert.equal(narrow, false, "exactly at the threshold is not narrow");
		await act(async () => harness.root.render(<Probe enabled={false} />));
		assert.equal(notify, undefined, "not observed while the paged view is off");
	});
});

// ─── the view switch ─────────────────────────────────────────────────────────

describe("the Pages | Continuous switch", () => {
	it("marks the current view and reports only a CHANGE", async () => {
		const harness = mount();
		const calls: boolean[] = [];
		const render = (paged: boolean) => act(async () => harness.root.render(<LessonViewToggle paged={paged} onChange={(next) => calls.push(next)} />));
		await render(false);
		const pages = () => harness.document.querySelector('[data-testid="lesson-view-pages"]')!;
		const continuous = () => harness.document.querySelector('[data-testid="lesson-view-continuous"]')!;
		assert.deepEqual([pages().textContent, continuous().textContent], ["Pages", "Continuous"]);
		assert.deepEqual([pages().getAttribute("aria-pressed"), continuous().getAttribute("aria-pressed")], ["false", "true"]);
		await click(continuous());
		assert.deepEqual(calls, [], "clicking the current view does nothing");
		await click(pages());
		assert.deepEqual(calls, [true]);
		await render(true);
		assert.deepEqual([pages().getAttribute("aria-pressed"), continuous().getAttribute("aria-pressed")], ["true", "false"]);
		await click(continuous());
		assert.deepEqual(calls, [true, false]);
	});

	it("saves the whole appearance section (the Settings dialog's PUT) and adopts the stored record", async () => {
		const requests: { url: string; method?: string; body: AppearanceSettings }[] = [];
		const harness = mount({
			fetch: async (url: string, init?: RequestInit) => {
				if (url === "/api/themes") return Response.json({ themes: [DEFAULT_THEME] });
				const body = JSON.parse(String(init?.body)) as AppearanceSettings;
				requests.push({ url, method: init?.method, body });
				// The server's record is canonical — it answers with what it stored.
				return Response.json({ settings: { version: 1, appearance: { ...body, proseFontSize: 18 } } });
			},
		});
		const saved: string[] = [];
		harness.window.addEventListener(SETTINGS_SAVED_EVENT, (event) => saved.push((event as CustomEvent<{ section: string }>).detail.section));
		let state!: { paged: boolean; set: (paged: boolean) => void; delta: AppearanceSettings | undefined };
		function Probe() {
			const [paged, set] = usePagedLessonsSetting();
			state = { paged, set, delta: useAppearance().delta };
			return null;
		}
		await act(async () => harness.root.render(<AppearanceProvider initialAppearance={{ proseFontSize: 20, adaptiveQuestions: false }} initialTheme={DEFAULT_THEME}><Probe /></AppearanceProvider>));
		assert.equal(state.paged, false, "factory default: the continuous transcript");
		await act(async () => { state.set(true); });
		assert.equal(state.paged, true);
		assert.deepEqual(requests, [{ url: "/api/settings/appearance", method: "PUT", body: { proseFontSize: 20, adaptiveQuestions: false, pagedLessons: true } }]);
		assert.deepEqual(state.delta, { proseFontSize: 18, adaptiveQuestions: false, pagedLessons: true }, "the acknowledged record wins");
		assert.deepEqual(saved, ["appearance"]);
		await act(async () => { state.set(false); });
		assert.equal(state.paged, false);
		assert.deepEqual(requests[1]!.body, { proseFontSize: 18, adaptiveQuestions: false, pagedLessons: false });
	});

	it("a failed save rolls the view back and announces nothing", async () => {
		const harness = mount({
			fetch: async (url: string) => url === "/api/themes" ? Response.json({ themes: [DEFAULT_THEME] }) : Response.json({ error: "nope" }, { status: 400 }),
		});
		const saved: string[] = [];
		harness.window.addEventListener(SETTINGS_SAVED_EVENT, () => saved.push("saved"));
		const errors: unknown[] = [];
		const originalError = console.error;
		console.error = (...args: unknown[]) => { errors.push(args); };
		let state!: { paged: boolean; set: (paged: boolean) => void; delta: AppearanceSettings | undefined };
		function Probe() {
			const [paged, set] = usePagedLessonsSetting();
			state = { paged, set, delta: useAppearance().delta };
			return null;
		}
		try {
			await act(async () => harness.root.render(<AppearanceProvider initialAppearance={{ proseFontSize: 20 }} initialTheme={DEFAULT_THEME}><Probe /></AppearanceProvider>));
			await act(async () => { state.set(true); });
			assert.equal(state.paged, false);
			assert.deepEqual(state.delta, { proseFontSize: 20 });
			assert.deepEqual(saved, []);
			assert.equal(errors.length, 1);
		} finally {
			console.error = originalError;
		}
	});
});

// ─── surviving a reload ──────────────────────────────────────────────────────

describe("paged lessons — the page being read survives a reload", () => {
	it("a pinned page is stored per session and restored on the next mount; following stores nothing", async () => {
		let harness = mount();
		let nav!: LessonNavigation;
		function Probe({ pages }: { pages: LessonPage[] }) {
			nav = useLessonNavigation(pages, "chat_a");
			return null;
		}
		await act(async () => harness.root.render(<Probe pages={PAGES} />));
		assert.equal(nav.activeIndex, 4);
		assert.equal(harness.store.get("lh:session-view:chat_a"), undefined);
		await act(async () => nav.goTo(2));
		assert.deepEqual(JSON.parse(harness.store.get("lh:session-view:chat_a")!).page, { pageId: "p3", index: 2 });
		const kept = harness.store.get("lh:session-view:chat_a")!;
		// "Reload": a fresh mount with the same storage, pages arriving after the first render.
		await act(async () => harness.root.unmount());
		harness.restore(); mounted = null;
		harness = mount();
		harness.store.set("lh:session-view:chat_a", kept);
		await act(async () => harness.root.render(<Probe pages={[]} />));
		await act(async () => harness.root.render(<Probe pages={PAGES} />));
		assert.deepEqual([nav.activeIndex, nav.following, nav.activePage?.id], [2, false, "p3"]);
		// Returning to the live step forgets the stored page.
		await act(async () => nav.followLive());
		assert.equal(harness.store.get("lh:session-view:chat_a"), undefined);
	});
});

describe("LessonProgressStrip", () => {
	const tree = { version: 1, edges: [], nodes: [{ id: "a", title: "Roots" }, { id: "b", title: "Markers" }] };
	const quiz = (nodeId: string, state: string) => ({ type: "tool-quiz", state, input: { nodeId, type: "check", question: "?" } });
	it("shows one segment per topic, the share done and the current topic", () => {
		const progress = lessonProgress([{ parts: [quiz("a", "output-available"), quiz("b", "input-available")] }], tree);
		const { document } = parseHTML(`<div id="x">${renderToStaticMarkup(<LessonProgressStrip progress={progress} />)}</div>`);
		assert.deepEqual([...document.querySelectorAll('[data-testid="lesson-progress-topic"]')].map((node) => node.getAttribute("data-status")), ["done", "current"]);
		assert.equal(document.querySelector('[data-testid="lesson-progress-label"]')!.textContent, "50% · 1 of 2 topics done · 1 left");
		assert.equal(document.querySelector('[data-testid="lesson-progress-current"]')!.textContent, "Now: Markers");
		assert.equal(document.querySelector('[role="progressbar"]')!.getAttribute("aria-valuenow"), "50");
	});
	it("before the lesson map exists it says which phase the session is in", () => {
		const { document } = parseHTML(`<div id="x">${renderToStaticMarkup(<LessonProgressStrip progress={lessonProgress([{ parts: [{ type: "text" }] }], null)} />)}</div>`);
		assert.equal(document.querySelector('[data-testid="lesson-progress-label"]')!.textContent, "Warm-up");
		assert.equal(document.querySelectorAll('[data-testid="lesson-progress-topic"]').length, 0);
	});
});
