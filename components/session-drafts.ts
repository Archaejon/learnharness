/**
 * WHAT A RELOAD WOULD OTHERWISE LOSE: per-session, per-device view state kept
 * in localStorage so a refresh or a restart returns the learner to the same
 * place. Three things, all unsent or purely presentational:
 *
 * - the half-filled answer to the pending question (keyed by its question key),
 * - the composer's unsent text,
 * - the lesson page being read (paged lessons), when it is not the live one.
 *
 * Nothing here is part of the session record; the server never sees it.
 * Every access is guarded: with storage unavailable the app behaves as before.
 */

import { DEFAULT_CONFIDENCE_INDEX, type QuestionDraft } from "../src/core/index.ts";

const PREFIX = "lh:session-view:";
/** Entries untouched this long are dropped the next time anything is written. */
const MAX_AGE_MS = 45 * 24 * 60 * 60 * 1000;

interface StoredForm {
	selected: number[];
	otherSelected: boolean;
	dontKnow: boolean;
	thinking: string;
	other: string;
	text: string;
	confidenceIndex: number;
}
interface StoredQuestion {
	form?: StoredForm;
	readingThinking?: string;
}
export interface StoredLessonPage {
	pageId: string;
	index: number;
}
interface StoredSessionView {
	at: number;
	questions?: Record<string, StoredQuestion>;
	composer?: string;
	page?: StoredLessonPage;
}

function storage(): Storage | null {
	try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; }
}

function read(chatId: string): StoredSessionView {
	try {
		const raw = storage()?.getItem(PREFIX + chatId);
		const value: unknown = raw ? JSON.parse(raw) : null;
		return value && typeof value === "object" && !Array.isArray(value) ? (value as StoredSessionView) : { at: 0 };
	} catch { return { at: 0 }; }
}

function prune(store: Storage, now: number): void {
	for (let i = store.length - 1; i >= 0; i--) {
		const key = store.key(i);
		if (!key?.startsWith(PREFIX)) continue;
		try {
			const at = (JSON.parse(store.getItem(key) ?? "null") as { at?: unknown } | null)?.at;
			if (typeof at !== "number" || now - at > MAX_AGE_MS) store.removeItem(key);
		} catch { store.removeItem(key); }
	}
}

let lastPrune = 0;
function update(chatId: string, change: (view: StoredSessionView) => void): void {
	const store = storage();
	if (!store) return;
	try {
		const view = read(chatId);
		change(view);
		const empty = !view.composer && !view.page && Object.keys(view.questions ?? {}).length === 0;
		if (empty) { store.removeItem(PREFIX + chatId); return; }
		const now = Date.now();
		view.at = now;
		store.setItem(PREFIX + chatId, JSON.stringify(view));
		if (now - lastPrune > 60 * 60 * 1000) { lastPrune = now; prune(store, now); }
	} catch { /* storage full or denied: the draft simply is not kept */ }
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

function reviveQuestion(stored: StoredQuestion | undefined): QuestionDraft | undefined {
	if (!stored || typeof stored !== "object") return undefined;
	const draft: QuestionDraft = {};
	const form = stored.form;
	if (form && typeof form === "object") {
		draft.form = {
			selection: {
				selected: new Set(Array.isArray(form.selected) ? form.selected.filter((n) => Number.isInteger(n) && n >= 0) : []),
				otherSelected: form.otherSelected === true,
				dontKnow: form.dontKnow === true,
			},
			thinking: text(form.thinking),
			other: text(form.other),
			text: text(form.text),
			confidenceIndex: Number.isInteger(form.confidenceIndex) && form.confidenceIndex >= 0 ? form.confidenceIndex : DEFAULT_CONFIDENCE_INDEX,
		};
	}
	if (typeof stored.readingThinking === "string") draft.readingThinking = stored.readingThinking;
	return draft.form || draft.readingThinking !== undefined ? draft : undefined;
}

export function readQuestionDrafts(chatId: string): Map<string, QuestionDraft> {
	const drafts = new Map<string, QuestionDraft>();
	for (const [key, stored] of Object.entries(read(chatId).questions ?? {})) {
		const draft = reviveQuestion(stored);
		if (draft) drafts.set(key, draft);
	}
	return drafts;
}

/** Replace the stored question drafts with the model's current ones. */
export function writeQuestionDrafts(chatId: string, drafts: ReadonlyMap<string, QuestionDraft>): void {
	update(chatId, (view) => {
		const questions: Record<string, StoredQuestion> = {};
		for (const [key, draft] of drafts) {
			const stored: StoredQuestion = {};
			if (draft.form) {
				const { selection, thinking, other, text: answer, confidenceIndex } = draft.form;
				stored.form = { selected: [...selection.selected], otherSelected: selection.otherSelected, dontKnow: selection.dontKnow, thinking, other, text: answer, confidenceIndex };
			}
			if (draft.readingThinking) stored.readingThinking = draft.readingThinking;
			if (stored.form || stored.readingThinking) questions[key] = stored;
		}
		if (Object.keys(questions).length > 0) view.questions = questions;
		else delete view.questions;
	});
}

export function readComposerDraft(chatId: string): string {
	return text(read(chatId).composer);
}

export function writeComposerDraft(chatId: string, value: string): void {
	update(chatId, (view) => {
		if (value.trim()) view.composer = value;
		else delete view.composer;
	});
}

export function readLessonPage(chatId: string): StoredLessonPage | null {
	const page = read(chatId).page;
	return page && typeof page.pageId === "string" && Number.isInteger(page.index) ? { pageId: page.pageId, index: page.index } : null;
}

/** null = following the live step (nothing to restore). */
export function writeLessonPage(chatId: string, page: StoredLessonPage | null): void {
	update(chatId, (view) => {
		if (page) view.page = page;
		else delete view.page;
	});
}
