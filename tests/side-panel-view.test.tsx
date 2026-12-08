import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { kbdEventForAction, type SideChatThread } from "../src/core/index.ts";
import { escAbortTarget, SidePanelHost, type SidePanelHostProps } from "../components/chat.tsx";
import type { SideThreadOpenArgs, SideThreadState } from "../components/use-side-thread.ts";

const dom = parseHTML("<!doctype html><html><body></body></html>");
(globalThis as Record<string, unknown>).window = dom.window;
(globalThis as Record<string, unknown>).document = dom.document;
(globalThis as Record<string, unknown>).HTMLElement = dom.window.HTMLElement;
(globalThis as Record<string, unknown>).Element = dom.window.Element;
(globalThis as Record<string, unknown>).Node = dom.window.Node;
(globalThis as Record<string, unknown>).Event = dom.window.Event;
(globalThis as Record<string, unknown>).CustomEvent = dom.window.CustomEvent;
const MouseEventCtor = dom.window.MouseEvent ?? class MouseEvent extends dom.window.Event {};
(dom.window as unknown as Record<string, unknown>).MouseEvent = MouseEventCtor;
(globalThis as Record<string, unknown>).MouseEvent = MouseEventCtor;
let activeElement: Element | null = null;
Object.defineProperty(dom.document, "activeElement", { configurable: true, get: () => activeElement });
dom.window.HTMLElement.prototype.focus = function () { activeElement = this; };
(globalThis as Record<string, unknown>).KeyboardEvent = dom.window.KeyboardEvent;
(globalThis as Record<string, unknown>).requestAnimationFrame ??= (cb: FrameRequestCallback) => setTimeout(cb, 0) as unknown as number;
(globalThis as Record<string, unknown>).cancelAnimationFrame ??= (id: number) => clearTimeout(id);
(globalThis as Record<string, unknown>).ResizeObserver ??= class {
	observe() {}
	unobserve() {}
	disconnect() {}
};
(globalThis as Record<string, unknown>).getComputedStyle ??= () => ({ getPropertyValue: () => "" }) as unknown as CSSStyleDeclaration;

function makeStorage(initial: Record<string, string> = {}, opts: { throwGet?: boolean; throwSet?: boolean } = {}) {
	const map = new Map(Object.entries(initial));
	return {
		getItem(key: string) {
			if (opts.throwGet) throw new Error("storage denied");
			return map.get(key) ?? null;
		},
		setItem(key: string, value: string) {
			if (opts.throwSet) throw new Error("storage denied");
			map.set(key, value);
		},
		removeItem(key: string) {
			map.delete(key);
		},
		clear() {
			map.clear();
		},
		key: () => null,
		get length() {
			return map.size;
		},
	} as unknown as Storage;
}

function makeThread(id: string, segmentId: string, text = "Why?"): SideChatThread {
	return {
		id,
		anchor: { messageId: segmentId, partId: `${segmentId}-t0`, blockIndex: 0, blockText: "Step" },
		open: true,
		createdAt: "2026-12-08T00:00:00Z",
		messages: [{ id: `${id}-m1`, role: "user", text, at: "2026-12-08T00:00:01Z" }],
	};
}

function makeState(segmentId: string, mode: "popover" | "panel", overrides: Partial<SideThreadState> = {}): SideThreadState {
	return {
		threadId: `side_${segmentId}`,
		segmentId,
		messages: [{ id: "m1", role: "user", text: "Why?", at: "2026-12-08T00:00:01Z" }],
		answering: false,
		streamText: "",
		mode,
		anchor: { kind: "composer" },
		...overrides,
	};
}

let container: HTMLElement | null = null;
let root: Root | null = null;

function click(el: Element | null) {
	assert.ok(el, "expected element to click");
	el.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true }));
}

function createSideHarness(initialState: SideThreadState | null = null, currentSegmentId: string | null = "seg1") {
	let state = initialState;
	const drafts = new Map<string, string>();
	const calls = {
		open: [] as SideThreadOpenArgs[],
		close: [] as (string | undefined)[],
		expand: 0,
		float: 0,
		finishDictation: [] as string[],
	};
	const sideThread: SidePanelHostProps["sideThread"] = {
		get state() {
			return state;
		},
		threads: [makeThread("side_seg1", "seg1")],
		currentSegmentId,
		open(args) {
			calls.open.push(args);
			const seg = args.sourceMessageId ?? currentSegmentId ?? "seg1";
			state = makeState(seg, state?.mode ?? "popover");
		},
		close(expected) {
			calls.close.push(expected);
			state = null;
		},
		expand() {
			calls.expand++;
			if (state) state = { ...state, mode: "panel" };
		},
		float() {
			calls.float++;
			if (state) state = { ...state, mode: "popover" };
		},
		draftFor: (id) => drafts.get(id) ?? "",
		saveDraft: (id, text) => {
			drafts.set(id, text);
		},
		ask: async () => true,
		stop() {},
	};
	return { sideThread, drafts, calls, setState: (next: SideThreadState | null) => { state = next; } };
}

async function mountHost(props: SidePanelHostProps) {
	if (!container) {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
	}
	await act(async () => {
		root!.render(<SidePanelHost {...props} />);
	});
}

beforeEach(() => {
	activeElement = null;
	Object.defineProperty(dom.window, "localStorage", { configurable: true, value: makeStorage() });
	// Bare `localStorage` must follow later overrides of dom.window.localStorage.
	Object.defineProperty(globalThis, "localStorage", { configurable: true, get: () => dom.window.localStorage });
	Object.defineProperty(dom.window, "localStorage", { configurable: true, value: makeStorage() });
});

function isHidden(el: Element | null): boolean {
	for (let n: Element | null = el; n; n = n.parentElement) {
		if (n.hasAttribute("hidden")) return true;
		const style = n.getAttribute("style") ?? "";
		if (/display\s*:\s*none/.test(style)) return true;
		if (/(^|\s)(hidden|invisible)(\s|$)/.test(n.getAttribute("class") ?? "")) return true;
	}
	return false;
}

afterEach(async () => {
	if (root) {
		await act(async () => {
			root!.unmount();
		});
		root = null;
	}
	container?.remove();
	container = null;
});

describe("side-panel-view: Button, Switch, Existing ways, Panel", () => {
	// plan 052 part 2: TopBar button has data-testid="side-panel-button", aria-expanded, and Open/Close side panel label
	it("renders side-panel-button with aria-expanded and Open/Close side panel label", async () => {
		const h = createSideHarness(null, "seg1");
		const props: SidePanelHostProps = {
			chatId: "c1",
			currentSegmentId: "seg1",
			formulaSheet: null,
			sideThread: h.sideThread,
			notesView: <div data-testid="fake-notes">Notes</div>,
		};
		await mountHost(props);

		const btn = document.querySelector('[data-testid="side-panel-button"]')!;
		assert.ok(btn, "side-panel-button must render");
		assert.equal(btn.getAttribute("aria-expanded"), "false");
		assert.equal(btn.getAttribute("aria-label") ?? btn.getAttribute("title"), "Open side panel");

		await act(async () => {
			click(btn);
		});
		await mountHost(props);

		assert.equal(btn.getAttribute("aria-expanded"), "true");
		assert.equal(btn.getAttribute("aria-label") ?? btn.getAttribute("title"), "Close side panel");
	});

	// plan 052 part 2: panel closed with a side question floating -> button docks it in the panel
	it("docks a floating side question when the button is clicked while panel is closed", async () => {
		const h = createSideHarness(makeState("seg1", "popover"), "seg1");
		const props: SidePanelHostProps = {
			chatId: "c1",
			currentSegmentId: "seg1",
			formulaSheet: null,
			sideThread: h.sideThread,
		};
		await mountHost(props);
		assert.ok(document.querySelector('[data-testid="side-thread-popover"]'));

		await act(async () => {
			click(document.querySelector('[data-testid="side-panel-button"]'));
		});
		await mountHost(props);

		assert.equal(h.calls.expand, 1);
		assert.ok(document.querySelector('[data-testid="side-thread-panel"]'));
		assert.equal(document.querySelector('[data-testid="side-thread-popover"]'), null);
	});

	// plan 052 part 2: panel closed otherwise -> opens in last used view (localStorage lh:side-panel-view), default side with input focused
	it("opens in side view by default with input focused, and remembers last view in localStorage", async () => {
		const h = createSideHarness(null, "seg1");
		const props: SidePanelHostProps = {
			chatId: "c1",
			currentSegmentId: "seg1",
			formulaSheet: { enabled: true, fileName: "formulas.md" },
			sideThread: h.sideThread,
			notesView: <div data-testid="fake-notes">Notes</div>,
		};
		await mountHost(props);

		await act(async () => {
			click(document.querySelector('[data-testid="side-panel-button"]'));
		});
		await mountHost(props);

		assert.ok(document.querySelector('[data-testid="side-thread-panel"]'));
		const input = document.querySelector('[data-testid="side-thread-input"]');
		assert.ok(input);
		assert.equal(document.activeElement, input);

		// Switch to Exam notes -> persists "notes"
		const notesTab = Array.from(document.querySelectorAll('[role="tab"]')).find((t) => t.textContent?.includes("Exam notes"))!;
		await act(async () => {
			click(notesTab);
		});
		assert.equal(dom.window.localStorage.getItem("lh:side-panel-view"), "notes");

		// Close and reopen -> opens in notes view
		await act(async () => {
			click(document.querySelector('[data-testid="side-panel-button"]'));
		});
		await act(async () => {
			click(document.querySelector('[data-testid="side-panel-button"]'));
		});
		assert.equal(document.querySelector('[data-testid="side-thread-panel"]')?.getAttribute("aria-label"), "Exam notes");
	});

	// plan 052 part 2: localStorage lh:side-panel-view="notes" counts only while exam notes are on
	it("ignores stored notes view when exam notes are off and opens side instead", async () => {
		Object.defineProperty(dom.window, "localStorage", {
			configurable: true,
			value: makeStorage({ "lh:side-panel-view": "notes" }),
		});
		const h = createSideHarness(null, "seg1");
		await mountHost({
			chatId: "c1",
			currentSegmentId: "seg1",
			formulaSheet: { enabled: false, fileName: "formulas.md" },
			sideThread: h.sideThread,
		});

		await act(async () => {
			click(document.querySelector('[data-testid="side-panel-button"]'));
		});
		assert.ok(document.querySelector('[data-testid="side-thread-input"]'));
		assert.equal(document.querySelector('[role="tablist"]'), null);
	});

	// plan 052 part 2: localStorage read/write in try/catch
	it("survives localStorage throwing on getItem and setItem", async () => {
		Object.defineProperty(dom.window, "localStorage", {
			configurable: true,
			value: makeStorage({}, { throwGet: true, throwSet: true }),
		});
		const h = createSideHarness(null, "seg1");
		await mountHost({
			chatId: "c1",
			currentSegmentId: "seg1",
			formulaSheet: { enabled: true, fileName: "formulas.md" },
			sideThread: h.sideThread,
			notesView: <div data-testid="fake-notes">Notes</div>,
		});

		await act(async () => {
			click(document.querySelector('[data-testid="side-panel-button"]'));
		});
		assert.ok(document.querySelector('[data-testid="side-thread-panel"]'));

		// switching to notes writes the view -> setItem throws too and must be survived
		const notesTab = Array.from(document.querySelectorAll('[role="tab"]')).find((t) => t.textContent?.includes("Exam notes"))!;
		await act(async () => {
			click(notesTab);
		});
		assert.equal(document.querySelector('[data-testid="side-thread-panel"]')?.getAttribute("aria-label"), "Exam notes");
	});

	// plan 052 part 2: panel open -> button closes and finishes running side dictation into draft
	it("closes the panel and finishes running side dictation into draft", async () => {
		const h = createSideHarness(makeState("seg1", "panel"), "seg1");
		const props: SidePanelHostProps = {
			chatId: "c1",
			currentSegmentId: "seg1",
			formulaSheet: null,
			sideThread: h.sideThread,
			finishSideDictation: async (threadId) => {
				h.calls.finishDictation.push(threadId);
			},
		};
		await mountHost(props);

		await act(async () => {
			click(document.querySelector('[data-testid="side-panel-button"]'));
		});
		await mountHost(props);

		assert.deepEqual(h.calls.finishDictation, ["side_seg1"]);
		assert.equal(document.querySelector('[data-testid="side-thread-panel"]'), null);
	});

	// plan 052 part 2: no lesson step yet (currentSegmentId is null) -> opens notes when on, disabled otherwise
	it("opens notes when currentSegmentId is null and notes are on, and disables button otherwise", async () => {
		const h = createSideHarness(null, null);
		await mountHost({
			chatId: "c1",
			currentSegmentId: null,
			formulaSheet: null,
			sideThread: h.sideThread,
		});
		const disabledBtn = document.querySelector<HTMLButtonElement>('[data-testid="side-panel-button"]')!;
		assert.equal(disabledBtn.disabled, true);

		await mountHost({
			chatId: "c1",
			currentSegmentId: null,
			formulaSheet: { enabled: true, fileName: "formulas.md" },
			sideThread: h.sideThread,
			notesView: <div data-testid="fake-notes">Notes</div>,
		});
		const enabledBtn = document.querySelector<HTMLButtonElement>('[data-testid="side-panel-button"]')!;
		assert.equal(enabledBtn.disabled, false);

		await act(async () => {
			click(enabledBtn);
		});
		assert.equal(document.querySelector('[data-testid="side-thread-panel"]')?.getAttribute("aria-label"), "Exam notes");
		const sideTab = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((t) => t.textContent?.includes("Side questions"))!;
		assert.equal(sideTab.disabled || sideTab.getAttribute("aria-disabled") === "true", true);
	});

	// plan 052 part 2: while formulaSheet.enabled, panel has role="tablist" with Side questions and Exam notes; without exam notes there are no tabs
	it("renders tablist with Side questions and Exam notes only while formulaSheet.enabled", async () => {
		const h = createSideHarness(makeState("seg1", "panel"), "seg1");
		await mountHost({
			chatId: "c1",
			currentSegmentId: "seg1",
			formulaSheet: { enabled: true, fileName: "formulas.md" },
			sideThread: h.sideThread,
			notesView: <div data-testid="fake-notes">Notes</div>,
		});
		const tabs = Array.from(document.querySelectorAll('[role="tablist"] [role="tab"]')).map((t) => t.textContent?.trim());
		assert.deepEqual(tabs, ["Side questions", "Exam notes"]);

		await mountHost({
			chatId: "c1",
			currentSegmentId: "seg1",
			formulaSheet: { enabled: false, fileName: "formulas.md" },
			sideThread: h.sideThread,
		});
		assert.equal(document.querySelector('[role="tablist"]'), null);
	});

	// plan 052 part 2: switching keeps side draft, running side answer, and opened views mounted (hidden); switching to notes finishes dictation
	it("keeps side view mounted when switching to notes and finishes running side dictation", async () => {
		const h = createSideHarness(makeState("seg1", "panel", { answering: true, streamText: "Streaming..." }), "seg1");
		h.drafts.set("side_seg1", "my draft");
		const props: SidePanelHostProps = {
			chatId: "c1",
			currentSegmentId: "seg1",
			formulaSheet: { enabled: true, fileName: "formulas.md" },
			sideThread: h.sideThread,
			finishSideDictation: async (id) => {
				h.calls.finishDictation.push(id);
			},
			notesView: <div data-testid="fake-notes">Notes</div>,
		};
		await mountHost(props);

		const notesTab = Array.from(document.querySelectorAll('[role="tab"]')).find((t) => t.textContent?.includes("Exam notes"))!;
		await act(async () => {
			click(notesTab);
		});
		assert.deepEqual(h.calls.finishDictation, ["side_seg1"]);
		assert.ok(document.querySelector('[data-testid="fake-notes"]'));
		// Side thread remains mounted (hidden) with its streaming answer and draft
		assert.ok(document.querySelector('[data-testid="side-thread"]'));
		assert.match(document.querySelector('[data-testid="side-streaming-answer"]')!.textContent!, /Streaming\.\.\./);

		const sideTab = Array.from(document.querySelectorAll('[role="tab"]')).find((t) => t.textContent?.includes("Side questions"))!;
		await act(async () => {
			click(sideTab);
		});
		assert.equal((document.querySelector('[data-testid="side-thread-input"]') as HTMLTextAreaElement).value, "my draft");
	});

	// plan 052 part 2: both views stay mounted (hidden) and keep their scroll positions while switching
	it("keeps both views mounted, hides the inactive one and keeps scroll positions", async () => {
		const h = createSideHarness(makeState("seg1", "panel"), "seg1");
		await mountHost({
			chatId: "c1",
			currentSegmentId: "seg1",
			formulaSheet: { enabled: true, fileName: "formulas.md" },
			sideThread: h.sideThread,
			notesView: <div data-testid="fake-notes">Notes</div>,
		});
		const tab = (name: string) =>
			Array.from(document.querySelectorAll('[role="tab"]')).find((t) => t.textContent?.includes(name))!;

		await act(async () => {
			click(tab("Exam notes"));
		});
		const sideEl = document.querySelector('[data-testid="side-thread"]') as HTMLElement;
		const notesEl = document.querySelector('[data-testid="fake-notes"]') as HTMLElement;
		assert.ok(sideEl && notesEl);
		assert.equal(isHidden(sideEl), true, "side view hidden while notes are shown");
		assert.equal(isHidden(notesEl), false);
		sideEl.scrollTop = 40;
		notesEl.scrollTop = 90;

		await act(async () => {
			click(tab("Side questions"));
		});
		assert.equal(document.querySelector('[data-testid="fake-notes"]'), notesEl, "notes stay mounted");
		assert.equal(isHidden(notesEl), true, "notes hidden while side questions are shown");
		assert.equal(isHidden(sideEl), false);
		assert.equal(document.querySelector('[data-testid="side-thread"]'), sideEl);
		assert.equal(sideEl.scrollTop, 40);
		assert.equal(notesEl.scrollTop, 90);
	});

	// plan 052 part 2: switching to Side questions with no conversation open opens the current step's one
	it("opens the current step's conversation when switching to Side questions with none open", async () => {
		Object.defineProperty(dom.window, "localStorage", {
			configurable: true,
			value: makeStorage({ "lh:side-panel-view": "notes" }),
		});
		const h = createSideHarness(null, "seg1");
		await mountHost({
			chatId: "c1",
			currentSegmentId: "seg1",
			formulaSheet: { enabled: true, fileName: "formulas.md" },
			sideThread: h.sideThread,
			notesView: <div data-testid="fake-notes">Notes</div>,
		});
		await act(async () => {
			click(document.querySelector('[data-testid="side-panel-button"]'));
		});
		assert.equal(document.querySelector('[data-testid="side-thread-panel"]')?.getAttribute("aria-label"), "Exam notes");
		assert.equal(h.calls.open.length, 0);

		const sideTab = Array.from(document.querySelectorAll('[role="tab"]')).find((t) => t.textContent?.includes("Side questions"))!;
		await act(async () => {
			click(sideTab);
		});
		assert.equal(h.calls.open.length, 1);
	});

	// plan 052 part 2: exam notes turned off while shown -> back to side conversation if one is open, else panel closes
	it("returns to open side conversation or closes panel when exam notes are turned off while shown", async () => {
		Object.defineProperty(dom.window, "localStorage", {
			configurable: true,
			value: makeStorage({ "lh:side-panel-view": "notes" }),
		});
		const h1 = createSideHarness(makeState("seg1", "panel"), "seg1");
		await mountHost({
			chatId: "c1",
			currentSegmentId: "seg1",
			formulaSheet: { enabled: true, fileName: "formulas.md" },
			sideThread: h1.sideThread,
			notesView: <div data-testid="fake-notes">Notes</div>,
		});
		assert.equal(document.querySelector('[data-testid="side-thread-panel"]')?.getAttribute("aria-label"), "Exam notes");

		await mountHost({
			chatId: "c1",
			currentSegmentId: "seg1",
			formulaSheet: { enabled: false, fileName: "formulas.md" },
			sideThread: h1.sideThread,
		});
		assert.ok(document.querySelector('[data-testid="side-thread-panel"]'));
		assert.equal(document.querySelector('[data-testid="side-thread-panel"]')?.getAttribute("aria-label"), "Side question");

	});

	// plan 052 part 2: exam notes turned off while shown, no side conversation open -> the panel closes
	it("closes the panel when exam notes are turned off while shown and no side conversation is open", async () => {
		Object.defineProperty(dom.window, "localStorage", {
			configurable: true,
			value: makeStorage({ "lh:side-panel-view": "notes" }),
		});
		const h2 = createSideHarness(null, "seg1");
		await mountHost({
			chatId: "c1",
			currentSegmentId: "seg1",
			formulaSheet: { enabled: true, fileName: "formulas.md" },
			sideThread: h2.sideThread,
			notesView: <div data-testid="fake-notes">Notes</div>,
		});
		await act(async () => {
			click(document.querySelector('[data-testid="side-panel-button"]'));
		});
		assert.equal(document.querySelector('[data-testid="side-thread-panel"]')?.getAttribute("aria-label"), "Exam notes");

		await mountHost({
			chatId: "c1",
			currentSegmentId: "seg1",
			formulaSheet: { enabled: false, fileName: "formulas.md" },
			sideThread: h2.sideThread,
		});
		assert.equal(document.querySelector('[data-testid="side-thread-panel"]'), null);
	});

	// plan 052 part 2: existing ways open floating when panel closed, and dock + switch to Side questions when panel open
	it("opens floating when panel is closed and docks + switches to Side questions when panel is open in notes view", async () => {
		Object.defineProperty(dom.window, "localStorage", {
			configurable: true,
			value: makeStorage({ "lh:side-panel-view": "notes" }),
		});
		const h = createSideHarness(null, "seg1");
		let triggerOpen: ((args: SideThreadOpenArgs) => void) | undefined;
		const props: SidePanelHostProps = {
			chatId: "c1",
			currentSegmentId: "seg1",
			formulaSheet: { enabled: true, fileName: "formulas.md" },
			sideThread: h.sideThread,
			notesView: <div data-testid="fake-notes">Notes</div>,
			onRegisterOpen: (fn) => {
				triggerOpen = fn;
			},
		};
		await mountHost(props);

		// Panel closed -> floating
		await act(async () => {
			triggerOpen?.({ sourceMessageId: "seg1", anchor: { kind: "composer" } });
		});
		await mountHost(props);
		assert.ok(document.querySelector('[data-testid="side-thread-popover"]'));

		// Reset to closed, open panel in notes view, then trigger existing open -> docks and switches to Side questions
		h.setState(null);
		await mountHost(props);
		await act(async () => {
			click(document.querySelector('[data-testid="side-panel-button"]'));
		});
		assert.equal(document.querySelector('[data-testid="side-thread-panel"]')?.getAttribute("aria-label"), "Exam notes");

		await act(async () => {
			triggerOpen?.({ sourceMessageId: "seg1", anchor: { kind: "composer" } });
		});
		await mountHost(props);
		assert.equal(document.querySelector('[data-testid="side-thread-panel"]')?.getAttribute("aria-label"), "Side question");
		assert.equal(document.querySelector('[data-testid="side-thread-popover"]'), null);
	});

	// plan 052 part 2: unpin floats the conversation and closes the panel
	it("unpinning floats the conversation and closes the panel", async () => {
		const h = createSideHarness(makeState("seg1", "panel"), "seg1");
		const props: SidePanelHostProps = {
			chatId: "c1",
			currentSegmentId: "seg1",
			formulaSheet: null,
			sideThread: h.sideThread,
		};
		await mountHost(props);

		await act(async () => {
			click(document.querySelector('[aria-label="Float side conversation"]'));
		});
		await mountHost(props);

		assert.equal(h.calls.float, 1);
		assert.equal(document.querySelector('[data-testid="side-thread-panel"]'), null);
		assert.ok(document.querySelector('[data-testid="side-thread-popover"]'));
	});

	// plan 052 part 2: toggle-question-thread shortcut with notes shown switches to Side questions
	it("switches to Side questions when toggle-question-thread shortcut fires while notes are shown", async () => {
		Object.defineProperty(dom.window, "localStorage", {
			configurable: true,
			value: makeStorage({ "lh:side-panel-view": "notes" }),
		});
		const h = createSideHarness(makeState("seg1", "panel"), "seg1");
		await mountHost({
			chatId: "c1",
			currentSegmentId: "seg1",
			formulaSheet: { enabled: true, fileName: "formulas.md" },
			sideThread: h.sideThread,
			notesView: <div data-testid="fake-notes">Notes</div>,
		});
		assert.equal(document.querySelector('[data-testid="side-thread-panel"]')?.getAttribute("aria-label"), "Exam notes");

		await act(async () => {
			dom.window.dispatchEvent(new dom.window.CustomEvent(kbdEventForAction("toggle-question-thread")));
		});
		assert.equal(document.querySelector('[data-testid="side-thread-panel"]')?.getAttribute("aria-label"), "Side question");
	});

	// plan 052 part 2: Escape never closes the notes, and never closes a side conversation hidden behind them
	it("never closes notes or a hidden side conversation on Escape", () => {
		assert.equal(
			escAbortTarget({
				abortAsk: false,
				sideThread: true,
				notesShown: true,
				mermaidFocus: false,
				planOpen: false,
				setupOpen: false,
				pending: false,
				problem: false,
				busy: false,
			}),
			null,
		);
	});

	// plan 052 part 2: floating popover uses fallback anchor rect at innerWidth - 440 when no composer is connected
	it("places floating popover at innerWidth - 440 when no composer is connected", async () => {
		const desc = Object.getOwnPropertyDescriptor(dom.window, "innerWidth");
		Object.defineProperty(dom.window, "innerWidth", { configurable: true, value: 1024 });
		try {
			const h = createSideHarness(makeState("seg1", "popover"), "seg1");
			await mountHost({
				chatId: "c1",
				currentSegmentId: "seg1",
				formulaSheet: null,
				sideThread: h.sideThread,
				composer: () => null,
			});
			const popover = document.querySelector('[data-testid="side-thread-popover"]') as HTMLElement;
			assert.ok(popover);
			assert.match(popover.getAttribute("style") ?? "", /left:\s*584px/);
		} finally {
			if (desc) Object.defineProperty(dom.window, "innerWidth", desc);
			else delete (dom.window as unknown as Record<string, unknown>).innerWidth;
		}
	});
});
