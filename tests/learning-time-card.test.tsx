import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { LEARNING_TIME_HIDDEN_KEY } from "../components/learning-time-visibility.ts";
import { StatsBar } from "../components/stats-bar.tsx";

function createMemoryStorage(): Storage {
	const map = new Map<string, string>();
	return {
		get length() {
			return map.size;
		},
		clear() {
			map.clear();
		},
		getItem(key: string) {
			return map.get(key) ?? null;
		},
		key(index: number) {
			return [...map.keys()][index] ?? null;
		},
		removeItem(key: string) {
			map.delete(key);
		},
		setItem(key: string, value: string) {
			map.set(key, String(value));
		},
	};
}

function installDom(storage: Storage) {
	const dom = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
	const win = dom.window as unknown as Window & typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
	Object.defineProperty(win, "localStorage", { value: storage, configurable: true });
	Object.assign(globalThis, {
		window: win,
		document: dom.document,
		HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element,
		Node: dom.window.Node,
		Event: dom.window.Event,
		KeyboardEvent: dom.window.KeyboardEvent,
		IS_REACT_ACT_ENVIRONMENT: true,
	});
	Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
	Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
}

async function mountStatsBar(learningMinutes: number, chatId?: string) {
	const container = document.getElementById("root")!;
	const root: Root = createRoot(container);
	await act(async () => {
		root.render(
			<InteractionLayersProvider>
				<StatsBar turns={[]} learningMinutes={learningMinutes} chatId={chatId} />
			</InteractionLayersProvider>,
		);
	});
	return {
		container,
		unmount: async () => {
			await act(async () => {
				root.unmount();
			});
		},
	};
}

function getTimerButton(container: Element): HTMLButtonElement {
	const el = container.querySelector('[data-testid="learning-minutes"]');
	assert.ok(el, "expected [data-testid='learning-minutes'] element");
	return el as HTMLButtonElement;
}

function getToggleRow(container: Element): HTMLButtonElement | null {
	return container.querySelector('[data-testid="learning-time-toggle"]') as HTMLButtonElement | null;
}

function getResetRow(container: Element): HTMLButtonElement | null {
	return container.querySelector('[data-testid="learning-time-reset"]') as HTMLButtonElement | null;
}

async function mouseEnter(el: Element) {
	await act(async () => {
		const MouseCtor = window.MouseEvent ?? window.Event;
		el.dispatchEvent(new MouseCtor("mouseover", { bubbles: true }));
		el.dispatchEvent(new window.Event("pointerover", { bubbles: true }));
	});
}

async function mouseLeave(el: Element) {
	await act(async () => {
		const MouseCtor = window.MouseEvent ?? window.Event;
		el.dispatchEvent(new MouseCtor("mouseout", { bubbles: true }));
		el.dispatchEvent(new window.Event("pointerout", { bubbles: true }));
	});
}

async function movePointer(from: Element, to: Element) {
	await act(async () => {
		const MouseCtor = window.MouseEvent ?? window.Event;
		from.dispatchEvent(new MouseCtor("mouseout", { bubbles: true, relatedTarget: to } as MouseEventInit));
		to.dispatchEvent(new MouseCtor("mouseover", { bubbles: true, relatedTarget: from } as MouseEventInit));
	});
}

async function clickEl(el: HTMLElement) {
	await act(async () => {
		const MouseCtor = window.MouseEvent ?? window.Event;
		el.dispatchEvent(new MouseCtor("click", { bubbles: true }));
	});
}

async function focusVisible(el: Element) {
	const origMatches = el.matches.bind(el);
	el.matches = (selector: string) => {
		if (selector === ":focus" || selector === ":focus-visible") return true;
		return origMatches(selector);
	};
	await act(async () => {
		const FocusCtor = window.FocusEvent ?? window.Event;
		el.dispatchEvent(new FocusCtor("focusin", { bubbles: true }));
	});
}

async function blurEl(el: Element) {
	await act(async () => {
		const FocusCtor = window.FocusEvent ?? window.Event;
		el.dispatchEvent(new FocusCtor("focusout", { bubbles: true }));
	});
}

async function pressEscape(target: Element) {
	await act(async () => {
		const KeyCtor = window.KeyboardEvent ?? window.Event;
		const evt = new KeyCtor("keydown", { key: "Escape", bubbles: true } as KeyboardEventInit);
		if (!window.KeyboardEvent) Object.defineProperty(evt, "key", { value: "Escape" });
		target.dispatchEvent(evt);
	});
}

describe("StatsBar learning-time hover card", () => {
	const originalFetch = globalThis.fetch;
	let storage: Storage;
	let mounted: Awaited<ReturnType<typeof mountStatsBar>> | undefined;
	let resetCalls: Array<{ url: string; method: string }>;
	let rejectReset: boolean;

	beforeEach(() => {
		storage = createMemoryStorage();
		installDom(storage);
		resetCalls = [];
		rejectReset = false;
		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
			if (url.includes("/clock-reset")) {
				resetCalls.push({ url, method: init?.method ?? "GET" });
				if (rejectReset) throw new Error("network error");
				return Response.json({ ok: true });
			}
			return Response.json({ models: [] });
		}) as typeof fetch;
	});

	afterEach(async () => {
		if (mounted) {
			await mounted.unmount();
			mounted = undefined;
		}
		globalThis.fetch = originalFetch;
	});

	// plan 045 part 2: before hover there is no card; the timer shows "12 min"
	it('renders no card before hover and shows "12 min" on the timer', async () => {
		mounted = await mountStatsBar(12, "chat_42");
		const timer = getTimerButton(mounted.container);
		assert.equal(timer.textContent?.trim(), "12 min");
		assert.equal(getToggleRow(mounted.container), null);
		assert.equal(getResetRow(mounted.container), null);
	});

	// plan 045 part 2: mouseEnter on the wrapper shows "Hide timer" and "Reset timer"; the timer still shows "12 min"
	it('shows "Hide timer" and "Reset timer" on wrapper mouseEnter while timer still shows "12 min"', async () => {
		mounted = await mountStatsBar(12, "chat_42");
		const timer = getTimerButton(mounted.container);
		const wrapper = timer.parentElement!;

		await mouseEnter(wrapper);
		assert.equal(getToggleRow(mounted.container)?.textContent?.trim(), "Hide timer");
		assert.equal(getResetRow(mounted.container)?.textContent?.trim(), "Reset timer");
		assert.equal(timer.textContent?.trim(), "12 min");
	});

	// plan 045 part 2: moving from the timer into the card keeps it open; mouseLeave from the wrapper closes it
	it("keeps card open when pointer moves from timer into card and closes on wrapper mouseLeave", async () => {
		mounted = await mountStatsBar(12, "chat_42");
		const timer = getTimerButton(mounted.container);
		const wrapper = timer.parentElement!;

		await mouseEnter(wrapper);
		const toggle = getToggleRow(mounted.container)!;
		assert.ok(toggle);

		await movePointer(timer, toggle);
		assert.ok(getToggleRow(mounted.container), "card must stay open when pointer moves from timer into card");

		await mouseLeave(wrapper);
		assert.equal(getToggleRow(mounted.container), null);
		assert.equal(getResetRow(mounted.container), null);
	});

	// plan 045 part 2: clicking "Hide timer" hides minutes (clock icon), writes lh.learning-time-hidden = "1", closes card; next hover reads "Show timer"
	it('hides minutes on "Hide timer" click, writes "1", closes card, and shows "Show timer" on next hover', async () => {
		mounted = await mountStatsBar(12, "chat_42");
		const timer = getTimerButton(mounted.container);
		const wrapper = timer.parentElement!;

		await mouseEnter(wrapper);
		await clickEl(getToggleRow(mounted.container)!);

		assert.equal(timer.textContent?.includes("min"), false);
		assert.ok(timer.querySelector("svg"), "expected ClockIcon svg when hidden");
		assert.equal(storage.getItem(LEARNING_TIME_HIDDEN_KEY), "1");
		assert.equal(getToggleRow(mounted.container), null);

		await mouseEnter(wrapper);
		assert.equal(getToggleRow(mounted.container)?.textContent?.trim(), "Show timer");
	});

	// plan 045 part 2: clicking "Reset timer" posts once to /api/chats/<chatId>/clock-reset with method POST and closes the card
	it('posts once to /api/chats/<chatId>/clock-reset on "Reset timer" click and closes the card', async () => {
		mounted = await mountStatsBar(12, "chat_42");
		const timer = getTimerButton(mounted.container);
		const wrapper = timer.parentElement!;

		await mouseEnter(wrapper);
		await clickEl(getResetRow(mounted.container)!);

		assert.deepEqual(resetCalls, [{ url: "/api/chats/chat_42/clock-reset", method: "POST" }]);
		assert.equal(getResetRow(mounted.container), null);
	});

	// plan 045 part 2: a rejected fetch throws nothing and closes the card
	it("swallows a rejected clock-reset fetch without throwing", async () => {
		rejectReset = true;
		mounted = await mountStatsBar(12, "chat_42");
		const timer = getTimerButton(mounted.container);
		const wrapper = timer.parentElement!;

		await mouseEnter(wrapper);
		await assert.doesNotReject(async () => {
			await clickEl(getResetRow(mounted!.container)!);
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
		assert.equal(resetCalls.length, 1);
		assert.equal(getResetRow(mounted.container), null);
	});

	// plan 045 part 2: without chatId, the card has only the hide/show row
	it("renders only the hide/show row when chatId is omitted", async () => {
		mounted = await mountStatsBar(12);
		const timer = getTimerButton(mounted.container);
		const wrapper = timer.parentElement!;

		await mouseEnter(wrapper);
		assert.equal(getToggleRow(mounted.container)?.textContent?.trim(), "Hide timer");
		assert.equal(getResetRow(mounted.container), null);
	});

	// plan 045 part 2: clicking the timer button changes nothing: no toggle, and no fetch
	it("does nothing when clicking the timer button itself", async () => {
		mounted = await mountStatsBar(12, "chat_42");
		const timer = getTimerButton(mounted.container);

		await clickEl(timer);
		assert.equal(timer.textContent?.trim(), "12 min");
		assert.equal(storage.getItem(LEARNING_TIME_HIDDEN_KEY), null);
		assert.equal(resetCalls.length, 0);
	});

	// plan 045 part 2: keyboard focus (focus-visible) on the timer opens the card; Escape closes it
	it("opens card on focus-visible focus and closes it on Escape", async () => {
		mounted = await mountStatsBar(12, "chat_42");
		const timer = getTimerButton(mounted.container);

		await focusVisible(timer);
		assert.equal(getToggleRow(mounted.container)?.textContent?.trim(), "Hide timer");
		assert.equal(getResetRow(mounted.container)?.textContent?.trim(), "Reset timer");

		await pressEscape(timer);
		assert.equal(getToggleRow(mounted.container), null);
		assert.equal(getResetRow(mounted.container), null);
	});

	// plan 045 part 2: focus leaving the wrapper closes the card
	it("closes card when focus leaves the wrapper", async () => {
		mounted = await mountStatsBar(12, "chat_42");
		const timer = getTimerButton(mounted.container);

		await focusVisible(timer);
		assert.ok(getToggleRow(mounted.container));

		await blurEl(timer);
		assert.equal(getToggleRow(mounted.container), null);
	});

	// plan 045 part 2: Tab moves into the rows (card stays open); focus leaving the wrapper closes it
	it("keeps card open when focus moves from timer into a row, closes when it leaves the row", async () => {
		mounted = await mountStatsBar(12, "chat_42");
		const timer = getTimerButton(mounted.container);

		await focusVisible(timer);
		const row = getToggleRow(mounted.container);
		assert.ok(row);

		await act(async () => {
			const FocusCtor = window.FocusEvent ?? window.Event;
			const focusOut = new FocusCtor("focusout", { bubbles: true, relatedTarget: row } as FocusEventInit);
			if (!window.FocusEvent) Object.defineProperty(focusOut, "relatedTarget", { value: row });
			const focusIn = new FocusCtor("focusin", { bubbles: true, relatedTarget: timer } as FocusEventInit);
			if (!window.FocusEvent) Object.defineProperty(focusIn, "relatedTarget", { value: timer });
			timer.dispatchEvent(focusOut);
			row.dispatchEvent(focusIn);
		});
		assert.ok(getToggleRow(mounted.container), "card stays open after Tab into a row");
		assert.ok(getResetRow(mounted.container));

		await act(async () => {
			const FocusCtor = window.FocusEvent ?? window.Event;
			const leaveOut = new FocusCtor("focusout", { bubbles: true, relatedTarget: document.body } as FocusEventInit);
			if (!window.FocusEvent) Object.defineProperty(leaveOut, "relatedTarget", { value: document.body });
			getResetRow(mounted!.container)!.dispatchEvent(leaveOut);
		});
		assert.equal(getToggleRow(mounted.container), null);
	});
});
