import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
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
		IS_REACT_ACT_ENVIRONMENT: true,
	});
	Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
	Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
}

async function mountStatsBar(learningMinutes: number) {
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

async function pointerDown(el: Element) {
	await act(async () => {
		el.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
	});
}

async function mouseDown(el: Element) {
	await act(async () => {
		const MouseCtor = window.MouseEvent ?? window.Event;
		el.dispatchEvent(new MouseCtor("mousedown", { bubbles: true }));
	});
}

async function clickEl(el: HTMLElement, detail = 1) {
	await act(async () => {
		const evt = window.MouseEvent
			? new window.MouseEvent("click", { bubbles: true, detail })
			: new window.Event("click", { bubbles: true });
		if (!window.MouseEvent) Object.defineProperty(evt, "detail", { value: detail });
		el.dispatchEvent(evt);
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

function stubFocusMatches(el: Element, { focused, focusVisible }: { focused: boolean; focusVisible: boolean }) {
	const origMatches = el.matches.bind(el);
	el.matches = (selector: string) => {
		if (selector === ":focus") return focused;
		if (selector === ":focus-visible") return focusVisible;
		return origMatches(selector);
	};
}

describe("StatsBar learning-time focus-visible behavior", () => {
	const originalFetch = globalThis.fetch;
	let mounted: Awaited<ReturnType<typeof mountStatsBar>> | undefined;

	beforeEach(() => {
		installDom(createMemoryStorage());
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

	// plan 045 part 2: clicking the timer button does nothing and pointer focus does not open the card
	it("keeps card closed after pointerdown focus on timer and closes card when Hide timer is clicked", async () => {
		mounted = await mountStatsBar(23);
		const btn = getLearningButton(mounted.container);
		const wrapper = btn.parentElement!;

		await hover(wrapper);
		const toggle = mounted.container.querySelector('[data-testid="learning-time-toggle"]') as HTMLButtonElement;
		assert.equal(toggle.textContent?.trim(), "Hide timer");

		await pointerDown(btn);
		await focusEl(btn);
		await clickEl(btn);
		assert.equal(btn.textContent?.trim(), "23 min");

		await clickEl(toggle);
		assert.equal(mounted.container.querySelector('[data-testid="learning-time-toggle"]'), null);
		await unhover(wrapper);
		assert.equal(btn.textContent?.trim(), "");
		assert.ok(btn.querySelector("svg"), "expected ClockIcon svg after hiding");
	});

	// plan 045 part 2: toggling via card row closes card and keeps timer face accurate
	it("closes card and restores minutes after toggling back via Show timer", async () => {
		mounted = await mountStatsBar(23);
		const btn = getLearningButton(mounted.container);
		const wrapper = btn.parentElement!;

		await hover(wrapper);
		await clickEl(mounted.container.querySelector('[data-testid="learning-time-toggle"]') as HTMLButtonElement);
		await unhover(wrapper);
		assert.ok(btn.querySelector("svg"));

		await hover(wrapper);
		const showBtn = mounted.container.querySelector('[data-testid="learning-time-toggle"]') as HTMLButtonElement;
		assert.equal(showBtn.textContent?.trim(), "Show timer");
		await clickEl(showBtn);
		assert.equal(mounted.container.querySelector('[data-testid="learning-time-toggle"]'), null);

		await unhover(wrapper);
		assert.equal(btn.textContent?.trim(), "23 min");
	});

	// plan 045 part 2: keyboard focus (focus-visible) opens card; non-focus-visible focus does not
	it("opens card on keyboard focus (focus-visible) and ignores non-focus-visible focus", async () => {
		mounted = await mountStatsBar(23);
		const btn = getLearningButton(mounted.container);

		stubFocusMatches(btn, { focused: true, focusVisible: false });
		await focusEl(btn);
		assert.equal(mounted.container.querySelector('[data-testid="learning-time-toggle"]'), null);
		await blurEl(btn);

		stubFocusMatches(btn, { focused: true, focusVisible: true });
		await focusEl(btn);
		const toggle = mounted.container.querySelector('[data-testid="learning-time-toggle"]') as HTMLButtonElement;
		assert.equal(toggle.textContent?.trim(), "Hide timer");

		await clickEl(toggle, 0);
		assert.equal(mounted.container.querySelector('[data-testid="learning-time-toggle"]'), null);

		await blurEl(btn);
		assert.ok(btn.querySelector("svg"));
	});

	// plan 045 part 2: pointer press clears keyboard-focus card and later keyboard focus reopens it
	it("clears keyboard-focus card on pointer press and reopens it on later keyboard focus", async () => {
		mounted = await mountStatsBar(23);
		const btn = getLearningButton(mounted.container);

		stubFocusMatches(btn, { focused: false, focusVisible: false });
		await focusEl(btn);
		assert.equal(mounted.container.querySelector('[data-testid="learning-time-toggle"]')?.textContent?.trim(), "Hide timer");

		await pointerDown(btn);
		assert.equal(mounted.container.querySelector('[data-testid="learning-time-toggle"]'), null);

		await focusEl(btn);
		assert.equal(mounted.container.querySelector('[data-testid="learning-time-toggle"]'), null);
		await clickEl(btn, 1);
		assert.equal(btn.textContent?.trim(), "23 min");

		await mouseDown(btn);
		await blurEl(btn);
		await focusEl(btn);
		assert.equal(mounted.container.querySelector('[data-testid="learning-time-toggle"]')?.textContent?.trim(), "Hide timer");
	});
});
