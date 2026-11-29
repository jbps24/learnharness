import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import {
	LEARNING_TIME_HIDDEN_KEY,
	readLearningTimeHidden,
	writeLearningTimeHidden,
} from "../components/learning-time-visibility.ts";
import { StatsBar } from "../components/stats-bar.tsx";

function createMemoryStorage(initial: Record<string, string> = {}): Storage {
	const map = new Map(Object.entries(initial));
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

function createThrowingStorage(): Storage {
	const fail = () => {
		throw new Error("storage denied");
	};
	return {
		get length() {
			return 0;
		},
		clear: fail,
		getItem: fail,
		key: fail,
		removeItem: fail,
		setItem: fail,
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
		IS_REACT_ACT_ENVIRONMENT: true,
	});
	Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
	Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
	return { dom, win };
}

async function mountStatsBar(learningMinutes?: number) {
	const container = document.getElementById("root")!;
	const root: Root = createRoot(container);
	await act(async () => {
		root.render(
			<InteractionLayersProvider>
				<StatsBar turns={[]} learningMinutes={learningMinutes} />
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

function getLearningButton(container: Element): HTMLButtonElement {
	const el = container.querySelector('[data-testid="learning-minutes"]');
	assert.ok(el, "expected [data-testid='learning-minutes'] element");
	assert.equal(el.tagName, "BUTTON");
	return el as HTMLButtonElement;
}

async function hover(el: Element) {
	await act(async () => {
		const MouseCtor = window.MouseEvent ?? window.Event;
		el.dispatchEvent(new MouseCtor("mouseover", { bubbles: true }));
		el.dispatchEvent(new window.Event("pointerover", { bubbles: true }));
	});
}

async function unhover(el: Element) {
	await act(async () => {
		const MouseCtor = window.MouseEvent ?? window.Event;
		el.dispatchEvent(new MouseCtor("mouseout", { bubbles: true }));
		el.dispatchEvent(new window.Event("pointerout", { bubbles: true }));
	});
}

async function focusEl(el: Element) {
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

async function clickEl(el: HTMLElement) {
	await act(async () => {
		const MouseCtor = window.MouseEvent ?? window.Event;
		el.dispatchEvent(new MouseCtor("click", { bubbles: true }));
	});
}

describe("learning-time-visibility storage helpers", () => {
	let storage: Storage;

	beforeEach(() => {
		storage = createMemoryStorage();
		installDom(storage);
	});

	// plan 026 part 1: LEARNING_TIME_HIDDEN_KEY is "lh.learning-time-hidden"
	it("uses the expected storage key", () => {
		assert.equal(LEARNING_TIME_HIDDEN_KEY, "lh.learning-time-hidden");
	});

	// plan 026 part 1: readLearningTimeHidden returns false when absent
	it("returns false when the key is absent", () => {
		assert.equal(readLearningTimeHidden(), false);
	});

	// plan 026 part 1: readLearningTimeHidden returns true when stored value is "1"
	it('returns true when stored value is "1"', () => {
		storage.setItem(LEARNING_TIME_HIDDEN_KEY, "1");
		assert.equal(readLearningTimeHidden(), true);
	});

	// plan 026 part 1: readLearningTimeHidden returns false when stored value is not "1"
	it('returns false when stored value is not "1"', () => {
		for (const value of ["0", "true", "false", "", "yes"]) {
			storage.setItem(LEARNING_TIME_HIDDEN_KEY, value);
			assert.equal(readLearningTimeHidden(), false);
		}
	});

	// plan 026 part 1: readLearningTimeHidden returns false when storage is unreadable
	it("returns false when storage throws", () => {
		installDom(createThrowingStorage());
		assert.equal(readLearningTimeHidden(), false);
	});

	// plan 026 part 1: writeLearningTimeHidden stores "1" on true and removes key on false
	it('writes "1" when hidden and removes the key when shown', () => {
		writeLearningTimeHidden(true);
		assert.equal(storage.getItem(LEARNING_TIME_HIDDEN_KEY), "1");

		writeLearningTimeHidden(false);
		assert.equal(storage.getItem(LEARNING_TIME_HIDDEN_KEY), null);
	});

	// plan 026 part 1: writeLearningTimeHidden swallows storage errors
	it("swallows storage errors on write", () => {
		installDom(createThrowingStorage());
		assert.doesNotThrow(() => writeLearningTimeHidden(true));
		assert.doesNotThrow(() => writeLearningTimeHidden(false));
	});
});

describe("StatsBar learning-time toggle", () => {
	const originalFetch = globalThis.fetch;
	let storage: Storage;
	let mounted: Awaited<ReturnType<typeof mountStatsBar>> | undefined;

	beforeEach(() => {
		storage = createMemoryStorage();
		installDom(storage);
		globalThis.fetch = (async () =>
			new Response(JSON.stringify({ models: [] }), {
				status: 200,
				headers: { "content-type": "application/json" },
			})) as typeof fetch;
	});

	afterEach(async () => {
		if (mounted) {
			await mounted.unmount();
			mounted = undefined;
		}
		globalThis.fetch = originalFetch;
	});

	// plan 026 part 1: rendered only when learningMinutes !== undefined
	it("renders no button when learningMinutes is undefined", async () => {
		mounted = await mountStatsBar(undefined);
		assert.equal(mounted.container.querySelector('[data-testid="learning-minutes"]'), null);
	});

	// plan 026 part 1: shown renders button[type="button"] with "{n} min" and shown aria-label
	it("renders a button with {n} min and shown aria-label", async () => {
		mounted = await mountStatsBar(23);
		const btn = getLearningButton(mounted.container);
		assert.equal(btn.getAttribute("type"), "button");
		assert.equal(btn.textContent?.trim(), "23 min");
		assert.equal(btn.getAttribute("aria-label"), "Learning time 23 min, click to hide");
	});

	// plan 026 part 1: zero minutes edge case
	it("renders 0 min and matching aria-label when learningMinutes is 0", async () => {
		mounted = await mountStatsBar(0);
		const btn = getLearningButton(mounted.container);
		assert.equal(btn.textContent?.trim(), "0 min");
		assert.equal(btn.getAttribute("aria-label"), "Learning time 0 min, click to hide");
	});

	// plan 026 part 1: hover while shown displays "Hide"; mouse leave restores "{n} min"
	it('shows "Hide" on hover and restores "{n} min" on leave', async () => {
		mounted = await mountStatsBar(23);
		const btn = getLearningButton(mounted.container);
		await hover(btn);
		assert.equal(btn.textContent?.trim(), "Hide");
		await unhover(btn);
		assert.equal(btn.textContent?.trim(), "23 min");
	});

	// plan 026 part 1: keyboard focus while shown displays "Hide"; blur restores "{n} min"
	it('shows "Hide" on keyboard focus and restores "{n} min" on blur', async () => {
		mounted = await mountStatsBar(23);
		const btn = getLearningButton(mounted.container);
		await focusEl(btn);
		assert.equal(btn.textContent?.trim(), "Hide");
		await blurEl(btn);
		assert.equal(btn.textContent?.trim(), "23 min");
	});

	// plan 026 part 1: click while shown hides minutes, renders ClockIcon, updates aria-label, writes "1"
	it('hides minutes on click, shows clock icon, updates aria-label, and stores "1"', async () => {
		mounted = await mountStatsBar(23);
		const btn = getLearningButton(mounted.container);
		await clickEl(btn);
		assert.equal(btn.textContent?.includes("min"), false);
		assert.ok(btn.querySelector("svg"), "expected ClockIcon svg when hidden");
		assert.equal(btn.getAttribute("aria-label"), "Learning time hidden, click to show");
		assert.equal(storage.getItem(LEARNING_TIME_HIDDEN_KEY), "1");
	});

	// plan 026 part 1: hover and focus while hidden display "Show"; leave/blur restore clock icon
	it('shows "Show" on hover and focus while hidden, and restores clock icon on leave/blur', async () => {
		mounted = await mountStatsBar(23);
		const btn = getLearningButton(mounted.container);
		await clickEl(btn);

		await hover(btn);
		assert.equal(btn.textContent?.trim(), "Show");
		await unhover(btn);
		assert.ok(btn.querySelector("svg"), "expected ClockIcon svg after unhover");

		await focusEl(btn);
		assert.equal(btn.textContent?.trim(), "Show");
		await blurEl(btn);
		assert.ok(btn.querySelector("svg"), "expected ClockIcon svg after blur");
	});

	// plan 026 part 1: click while hidden restores "{n} min", updates aria-label, removes storage key
	it('restores "{n} min" on click while hidden, updates aria-label, and removes storage key', async () => {
		mounted = await mountStatsBar(23);
		const btn = getLearningButton(mounted.container);
		await clickEl(btn);
		await clickEl(btn);
		assert.equal(btn.textContent?.trim(), "23 min");
		assert.equal(btn.getAttribute("aria-label"), "Learning time 23 min, click to hide");
		assert.equal(storage.getItem(LEARNING_TIME_HIDDEN_KEY), null);
	});

	// plan 026 part 1: stored "1" at mount starts hidden after mount; server render shows time
	it('starts hidden on mount when storage has "1" while server render shows time', async () => {
		storage.setItem(LEARNING_TIME_HIDDEN_KEY, "1");
		const ssrHtml = renderToStaticMarkup(
			<InteractionLayersProvider>
				<StatsBar turns={[]} learningMinutes={23} />
			</InteractionLayersProvider>,
		);
		assert.ok(ssrHtml.includes("23 min"), "server render must show time before hydration");

		mounted = await mountStatsBar(23);
		const btn = getLearningButton(mounted.container);
		assert.equal(btn.textContent?.includes("min"), false);
		assert.ok(btn.querySelector("svg"), "expected ClockIcon svg when stored hidden");
		assert.equal(btn.getAttribute("aria-label"), "Learning time hidden, click to show");
	});

	// plan 026 part 1: storage throwing still allows toggling in memory
	it("still toggles in memory when storage throws", async () => {
		installDom(createThrowingStorage());
		mounted = await mountStatsBar(23);
		const btn = getLearningButton(mounted.container);
		assert.equal(btn.textContent?.trim(), "23 min");

		await clickEl(btn);
		assert.equal(btn.textContent?.includes("min"), false);
		assert.ok(btn.querySelector("svg"));
		assert.equal(btn.getAttribute("aria-label"), "Learning time hidden, click to show");

		await clickEl(btn);
		assert.equal(btn.textContent?.trim(), "23 min");
		assert.equal(btn.getAttribute("aria-label"), "Learning time 23 min, click to hide");
	});
});
