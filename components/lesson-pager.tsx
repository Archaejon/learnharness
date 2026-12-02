"use client";

/**
 * PAGED LESSONS — the session view's page chrome (Appearance → Paged lessons).
 *
 * core/lesson-pages.ts projects the transcript one step per page; this file
 * holds everything the session renders AROUND a page: which page is showing
 * (useLessonNavigation), the outline panel, the pager bar under the page,
 * the Pages | Continuous switch in the top bar, and the small local stores
 * (outline folded, container width). Chat keeps the transcript itself — it
 * renders the active page by skipping the parts outside its slices.
 *
 * Everything here is presentation over derived state: no record, stream or
 * dock logic. The one write is the view switch, which saves the same
 * appearance section the Settings dialog saves.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { ArrowLeftIcon, ArrowRightIcon, CheckIcon, ListTreeIcon, PanelLeftCloseIcon } from "lucide-react";
import { Hint } from "@/components/ui/hint";
import { cn } from "@/lib/utils";
import { useAppearance } from "@/components/settings/appearance";
import { notifySettingsSaved } from "@/components/settings-signal";
import { lessonProgressLabel, lessonSections, pageIndexOfMessage, type AppearanceSettings, type LessonPage, type LessonProgress, type UserSettings } from "@/src/core";
import { readLessonPage, writeLessonPage } from "@/components/session-drafts";

// ─── which page is showing ───────────────────────────────────────────────────

/** FOLLOW is the default: the active page is always the last one, so new
 *  steps and streaming advance on their own. Reviewing pins a page by id
 *  (its index is the fallback if the id ever leaves the list). */
export type LessonNav = { follow: true } | { follow: false; pageId: string; index: number };

export function activeLessonPage(pages: readonly LessonPage[], nav: LessonNav): number {
	if (pages.length === 0) return -1;
	if (nav.follow) return pages.length - 1;
	const pinned = pages.findIndex((page) => page.id === nav.pageId);
	return pinned >= 0 ? pinned : Math.max(0, Math.min(nav.index, pages.length - 1));
}

/** Landing on the last page IS following; any earlier page pins. */
export function lessonNavFor(pages: readonly LessonPage[], index: number): LessonNav {
	const last = pages.length - 1;
	const target = Math.max(0, Math.min(index, last));
	return target >= last ? { follow: true } : { follow: false, pageId: pages[target]!.id, index: target };
}

function sameNav(a: LessonNav, b: LessonNav): boolean {
	return a.follow ? b.follow : !b.follow && a.pageId === b.pageId;
}

export interface LessonNavigation {
	/** -1 when there are no pages. */
	activeIndex: number;
	activePage: LessonPage | undefined;
	/** The active page is the last (live) one. */
	onLast: boolean;
	following: boolean;
	goTo: (index: number) => void;
	/** Relative move from wherever the navigation stands NOW — two quick
	 *  key presses move two steps even before a render lands between them. */
	step: (delta: number) => void;
	followLive: () => void;
	/** Show the page holding a native message id. True when it is (now)
	 *  showing or about to be; false when no page holds it. */
	reveal: (sourceMessageId: string) => boolean;
}

export function useLessonNavigation(pages: readonly LessonPage[], chatId?: string): LessonNavigation {
	const [nav, setNav] = useState<LessonNav>({ follow: true });
	const activeIndex = activeLessonPage(pages, nav);
	const pagesRef = useRef(pages);
	pagesRef.current = pages;
	// The page being read survives a reload (session-drafts.ts): restored once,
	// when the pages first exist; afterwards every move is written back.
	const restored = useRef(false);
	const hasPages = pages.length > 0;
	useEffect(() => {
		if (restored.current || !hasPages) return;
		restored.current = true;
		const stored = chatId ? readLessonPage(chatId) : null;
		if (!stored) return;
		const current = pagesRef.current;
		const byId = current.findIndex((page) => page.id === stored.pageId);
		setNav(lessonNavFor(current, byId >= 0 ? byId : stored.index));
	}, [chatId, hasPages]);
	useEffect(() => {
		if (!restored.current || !chatId) return;
		writeLessonPage(chatId, nav.follow ? null : { pageId: nav.pageId, index: nav.index });
	}, [chatId, nav]);
	const goTo = useCallback((index: number) => {
		const next = lessonNavFor(pagesRef.current, index);
		setNav((previous) => (sameNav(previous, next) ? previous : next));
	}, []);
	const step = useCallback((delta: number) => {
		setNav((previous) => {
			const next = lessonNavFor(pagesRef.current, activeLessonPage(pagesRef.current, previous) + delta);
			return pagesRef.current.length === 0 || sameNav(previous, next) ? previous : next;
		});
	}, []);
	const followLive = useCallback(() => setNav((previous) => (previous.follow ? previous : { follow: true })), []);
	const reveal = useCallback((sourceMessageId: string) => {
		const index = pageIndexOfMessage(pagesRef.current, sourceMessageId);
		if (index < 0) return false;
		goTo(index);
		return true;
	}, [goTo]);
	return {
		activeIndex,
		activePage: pages[activeIndex],
		onLast: activeIndex === pages.length - 1,
		following: nav.follow,
		goTo, step, followLive, reveal,
	};
}

// ─── the view switch (the same save the Settings dialog makes) ───────────────

/** The Paged lessons setting and its writer: PUT the whole appearance
 *  section (replace-whole, like the dialog), adopt the acknowledged record.
 *  Applied at once and rolled back if the save fails. */
export function usePagedLessonsSetting(): readonly [boolean, (paged: boolean) => void] {
	const { appearance, delta, onAppearanceChange } = useAppearance();
	const deltaRef = useRef(delta);
	deltaRef.current = delta;
	const writing = useRef(false);
	const current = appearance.pagedLessons;
	const set = useCallback((paged: boolean) => {
		if (writing.current) return;
		const previous = deltaRef.current;
		const next: AppearanceSettings = { ...previous, pagedLessons: paged };
		writing.current = true;
		onAppearanceChange(next);
		void (async () => {
			try {
				const response = await fetch("/api/settings/appearance", {
					method: "PUT",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(next),
				});
				if (!response.ok) throw new Error(`status ${response.status}`);
				const reply = (await response.json().catch(() => null)) as { settings?: UserSettings } | null;
				const stored = reply?.settings;
				if (!stored || typeof stored !== "object" || !stored.appearance || typeof stored.appearance !== "object") throw new Error("unconfirmed");
				onAppearanceChange(stored.appearance);
				notifySettingsSaved("appearance");
			} catch (error) {
				console.error("saving the lesson view failed:", error);
				onAppearanceChange(previous);
			} finally {
				writing.current = false;
			}
		})();
	}, [onAppearanceChange]);
	return [current, set];
}

/** Pages | Continuous — the session's own switch for the Paged lessons
 *  setting (the kind-filter register: a quiet two-segment control). */
export function LessonViewToggle({ paged, onChange, className }: {
	paged: boolean;
	onChange: (paged: boolean) => void;
	className?: string;
}) {
	return (
		<div role="group" aria-label="Lesson view" data-testid="lesson-view-toggle"
			className={cn("lh-no-drag flex shrink-0 items-center gap-0.5 rounded-full border border-border/80 p-0.5 font-ui", className)}>
			{([[true, "Pages", "One step per page, with an outline"], [false, "Continuous", "One continuous transcript"]] as const).map(([value, label, title]) => (
				<button key={label} type="button" aria-pressed={paged === value} title={title}
					data-testid={value ? "lesson-view-pages" : "lesson-view-continuous"}
					onClick={() => { if (paged !== value) onChange(value); }}
					className={cn(
						"cursor-pointer rounded-full px-2 py-0.5 text-[11px] font-medium uppercase tracking-wide transition-colors",
						paged === value ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
					)}>
					{label}
				</button>
			))}
		</div>
	);
}

// ─── lesson progress ─────────────────────────────────────────────────────────

/** Under the top bar: one segment per topic on the lesson map (done, current,
 *  still to come) and a line saying how much is done and how much is left.
 *  Derived from the transcript (core/lesson-progress.ts); both lesson views. */
export function LessonProgressStrip({ progress }: { progress: LessonProgress }) {
	const label = lessonProgressLabel(progress);
	const current = !progress.complete && progress.current ? progress.current.title : null;
	return (
		<div data-testid="lesson-progress" data-session-find-exclude="" data-percent={progress.percent}
			className="flex shrink-0 items-center gap-3 border-b border-border/60 px-4 py-1.5 font-ui text-xs text-muted-foreground">
			<div role="progressbar" aria-label="Lesson progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress.percent} aria-valuetext={label}
				className="flex h-1.5 min-w-24 max-w-md flex-1 items-stretch gap-0.5">
				{progress.total === 0 ? (
					<span className={cn("flex-1 rounded-full", progress.complete ? "bg-primary" : "bg-border/70")} />
				) : progress.topics.map((topic, index) => (
					<span key={topic.id} data-testid="lesson-progress-topic" data-status={topic.status}
						title={`${index + 1}. ${topic.title} (${topic.status === "done" ? "done" : topic.status === "current" ? "in progress" : "to come"})`}
						className={cn(
							"flex-1 rounded-full",
							topic.status === "done" ? "bg-primary" : topic.status === "current" ? "animate-pulse bg-primary/45" : "bg-border/70",
						)} />
				))}
			</div>
			<span data-testid="lesson-progress-label" className="shrink-0 tabular-nums">{label}</span>
			{current && <span data-testid="lesson-progress-current" className="min-w-0 flex-1 truncate text-muted-foreground/70" title={current}>Now: {current}</span>}
		</div>
	);
}

// ─── the pager bar ───────────────────────────────────────────────────────────

const PAGER_BUTTON = "flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40";

/** Under the page: Previous · Step N of M (· Go to current step) · Next. */
export function LessonPagerBar({ index, count, onGoTo, onCurrent }: {
	index: number;
	count: number;
	onGoTo: (index: number) => void;
	onCurrent: () => void;
}) {
	if (count <= 0 || index < 0) return null;
	const onLast = index >= count - 1;
	return (
		<nav aria-label="Lesson steps" data-testid="lesson-pager" data-session-find-exclude=""
			className="mt-4 flex items-center gap-2 border-t border-border/60 pt-3 font-ui text-xs text-muted-foreground">
			<Hint label="Previous step" action="lesson-prev-page">
				<button type="button" data-testid="lesson-previous" className={PAGER_BUTTON} disabled={index <= 0} onClick={() => onGoTo(index - 1)}>
					<ArrowLeftIcon aria-hidden className="size-3.5" />
					Previous
				</button>
			</Hint>
			<div className="flex min-w-0 flex-1 flex-wrap items-center justify-center gap-x-3 gap-y-1">
				<span data-testid="lesson-position" className="tabular-nums">Step {index + 1} of {count}</span>
				{!onLast && (
					<button type="button" data-testid="lesson-current" className={cn(PAGER_BUTTON, "text-foreground")} onClick={onCurrent}>
						Go to current step
						<ArrowRightIcon aria-hidden className="size-3.5" />
					</button>
				)}
			</div>
			<Hint label="Next step" action="lesson-next-page">
				<button type="button" data-testid="lesson-next" className={PAGER_BUTTON} disabled={onLast} onClick={() => onGoTo(index + 1)}>
					Next
					<ArrowRightIcon aria-hidden className="size-3.5" />
				</button>
			</Hint>
		</nav>
	);
}

// ─── the outline ─────────────────────────────────────────────────────────────

/** Every question on the page has an answer (and there is at least one). */
export function lessonPageComplete(page: LessonPage): boolean {
	return page.questions > 0 && page.answered === page.questions;
}

/** The outline: sections (topics) and their pages. `overlay` floats it over
 *  the transcript (narrow sessions) instead of taking a column. */
export function LessonOutline({ pages, activeIndex, onNavigate, onClose, overlay = false }: {
	pages: readonly LessonPage[];
	activeIndex: number;
	onNavigate: (index: number) => void;
	onClose: () => void;
	overlay?: boolean;
}) {
	const sections = lessonSections(pages);
	const listRef = useRef<HTMLElement | null>(null);
	// Keep the active row in view as the lesson advances or a jump lands.
	useEffect(() => {
		listRef.current?.querySelector<HTMLElement>('[aria-current="step"]')?.scrollIntoView?.({ block: "nearest" });
	}, [activeIndex, pages.length]);
	return (
		<aside aria-label="Lesson outline" data-testid="lesson-outline" data-overlay={overlay ? "" : undefined} data-session-find-exclude=""
			className={cn(
				"flex w-64 shrink-0 flex-col border-r border-border bg-background",
				overlay && "absolute inset-y-0 left-0 z-20 max-w-[85%] shadow-xl",
			)}>
			<div className="flex h-10 shrink-0 items-center gap-2 pl-3 pr-2">
				<span className="min-w-0 flex-1 truncate font-ui text-xs uppercase tracking-widest text-muted-foreground/70">Outline</span>
				{pages.length > 0 && (
					<span data-testid="lesson-outline-position" className="font-ui text-xs tabular-nums text-muted-foreground/70">{activeIndex + 1}/{pages.length}</span>
				)}
				<Hint label="Hide outline" side="bottom">
					<button type="button" data-testid="lesson-outline-close" aria-label="Hide outline" onClick={onClose}
						className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
						<PanelLeftCloseIcon aria-hidden className="size-3.5" />
					</button>
				</Hint>
			</div>
			<nav ref={listRef} aria-label="Lesson steps by topic" className="min-h-0 flex-1 overflow-y-auto pb-4">
				{sections.map((section) => (
					<section key={`${section.key}:${section.pages[0]!.id}`} data-testid="lesson-outline-section" data-group={section.key}>
						<h3 className="truncate px-3 pb-1 pt-3 font-ui text-[11px] font-medium uppercase tracking-wider text-muted-foreground" title={section.title}>
							{section.title}
						</h3>
						<ol>
							{section.pages.map((page) => {
								const active = page.index === activeIndex;
								const live = page.index === pages.length - 1;
								return (
									<li key={page.id}>
										<button type="button" data-testid="lesson-outline-row" data-page-id={page.id}
											aria-current={active ? "step" : undefined} title={page.title}
											onClick={() => onNavigate(page.index)}
											className={cn(
												"flex w-full cursor-pointer items-baseline gap-2 py-1 pl-3 pr-2 text-left text-sm hover:bg-accent",
												active ? "bg-accent text-foreground" : "text-muted-foreground",
											)}>
											<span className="w-5 shrink-0 text-right font-ui text-[11px] tabular-nums text-muted-foreground/70">{page.index + 1}</span>
											<span className="min-w-0 flex-1 truncate font-prose">{page.title}</span>
											{live ? (
												<span data-testid="lesson-outline-live" role="img" aria-label={page.hasPending ? "Current step, in progress" : "Current step"}
													className={cn("size-1.5 shrink-0 self-center rounded-full", page.hasPending ? "bg-primary" : "border border-primary")} />
											) : lessonPageComplete(page) ? (
												<CheckIcon data-testid="lesson-outline-done" role="img" aria-label="Questions answered" className="size-3 shrink-0 self-center text-muted-foreground/60" />
											) : null}
										</button>
									</li>
								);
							})}
						</ol>
					</section>
				))}
			</nav>
		</aside>
	);
}

/** The folded outline: one button on a slim rail. */
export function LessonOutlineRail({ activeIndex, count, onOpen }: { activeIndex: number; count: number; onOpen: () => void }) {
	return (
		<div data-testid="lesson-outline-rail" data-session-find-exclude="" className="flex w-9 shrink-0 flex-col items-center border-r border-border/60 pt-2">
			<Hint label="Show outline" side="right">
				<button type="button" data-testid="lesson-outline-open" aria-label="Show outline" aria-expanded={false} onClick={onOpen}
					className="flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
					<ListTreeIcon aria-hidden className="size-4" />
				</button>
			</Hint>
			{count > 0 && (
				<span aria-hidden className="mt-1 font-ui text-[10px] tabular-nums leading-tight text-muted-foreground/60">{activeIndex + 1}<br />{count}</span>
			)}
		</div>
	);
}

// ─── local view state ────────────────────────────────────────────────────────

const OUTLINE_STORAGE_KEY = "lh:lesson-outline";

/** Whether the outline column is folded — remembered on this device. Opens
 *  unfolded until the stored choice is read (after mount: SSR-safe). */
export function useLessonOutlineFolded(): readonly [boolean, (folded: boolean) => void] {
	const [folded, setFolded] = useState(false);
	useEffect(() => {
		try {
			if (window.localStorage.getItem(OUTLINE_STORAGE_KEY) === "folded") setFolded(true);
		} catch {
			/* storage unavailable: the outline simply starts open */
		}
	}, []);
	const set = useCallback((next: boolean) => {
		setFolded(next);
		try {
			window.localStorage.setItem(OUTLINE_STORAGE_KEY, next ? "folded" : "open");
		} catch {
			/* not remembered, still applied */
		}
	}, []);
	return [folded, set];
}

/** Below this session-area width the outline floats instead of taking a
 *  column (it would squeeze the transcript). */
export const LESSON_OUTLINE_NARROW_PX = 900;

/** Silent during SSR (client components still render on the server). */
const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** Is the element narrower than `threshold`? False until measured — before
 *  paint, so a narrow session never flashes the full column first. */
export function useNarrowContainer(ref: RefObject<HTMLElement | null>, threshold = LESSON_OUTLINE_NARROW_PX, enabled = true): boolean {
	const [narrow, setNarrow] = useState(false);
	useIsoLayoutEffect(() => {
		const element = ref.current;
		if (!enabled || !element || typeof ResizeObserver === "undefined") return;
		const measure = () => {
			const width = element.getBoundingClientRect().width;
			if (width > 0) setNarrow(width < threshold);
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		return () => observer.disconnect();
	}, [ref, threshold, enabled]);
	return narrow;
}

/** The outline as the session places it: a column when there is room and it
 *  is unfolded, a rail when folded, and on narrow sessions a rail whose
 *  button floats the outline over the transcript (picking a step closes it). */
export function LessonOutlinePanel({ pages, activeIndex, onNavigate, narrow }: {
	pages: readonly LessonPage[];
	activeIndex: number;
	onNavigate: (index: number) => void;
	narrow: boolean;
}) {
	const [folded, setFolded] = useLessonOutlineFolded();
	const [floating, setFloating] = useState(false);
	useEffect(() => { if (!narrow) setFloating(false); }, [narrow]);
	useEffect(() => {
		if (!floating) return;
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.defaultPrevented) return;
			event.preventDefault();
			event.stopPropagation();
			setFloating(false);
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [floating]);
	if (narrow) {
		return (
			<>
				<LessonOutlineRail activeIndex={activeIndex} count={pages.length} onOpen={() => setFloating(true)} />
				{floating && (
					<>
						<div aria-hidden data-testid="lesson-outline-backdrop" data-session-find-exclude="" className="absolute inset-0 z-10 bg-background/60" onClick={() => setFloating(false)} />
						<LessonOutline overlay pages={pages} activeIndex={activeIndex} onClose={() => setFloating(false)}
							onNavigate={(index) => { setFloating(false); onNavigate(index); }} />
					</>
				)}
			</>
		);
	}
	if (folded) return <LessonOutlineRail activeIndex={activeIndex} count={pages.length} onOpen={() => setFolded(false)} />;
	return <LessonOutline pages={pages} activeIndex={activeIndex} onNavigate={onNavigate} onClose={() => setFolded(true)} />;
}
