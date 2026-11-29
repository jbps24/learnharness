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

	it("shows clock icon (not Show) after pointerdown click then mouseout even while still focused", async () => {
		mounted = await mountStatsBar(23);
		const btn = getLearningButton(mounted.container);

		await hover(btn);
		assert.equal(btn.textContent?.trim(), "Hide");

		await pointerDown(btn);
		await focusEl(btn);
		await clickEl(btn);
		assert.equal(btn.textContent?.trim(), "Show");

		await unhover(btn);
		assert.equal(btn.textContent?.trim(), "");
		assert.ok(btn.querySelector("svg"), "expected ClockIcon svg after mouseout while still focused");
	});

	it("shows minutes (not Hide) after mousedown click then mouseout when toggling back", async () => {
		mounted = await mountStatsBar(23);
		const btn = getLearningButton(mounted.container);

		await hover(btn);
		await mouseDown(btn);
		await focusEl(btn);
		await clickEl(btn);
		await unhover(btn);
		assert.ok(btn.querySelector("svg"));

		await hover(btn);
		assert.equal(btn.textContent?.trim(), "Show");
		await mouseDown(btn);
		await clickEl(btn);
		assert.equal(btn.textContent?.trim(), "Hide");

		await unhover(btn);
		assert.equal(btn.textContent?.trim(), "23 min");
	});

	it("shows Hide/Show on keyboard focus (focus-visible) and ignores non-focus-visible focus", async () => {
		mounted = await mountStatsBar(23);
		const btn = getLearningButton(mounted.container);

		stubFocusMatches(btn, { focused: true, focusVisible: false });
		await focusEl(btn);
		assert.equal(btn.textContent?.trim(), "23 min");
		await blurEl(btn);

		stubFocusMatches(btn, { focused: true, focusVisible: true });
		await focusEl(btn);
		assert.equal(btn.textContent?.trim(), "Hide");

		await clickEl(btn, 0);
		assert.equal(btn.textContent?.trim(), "Show");

		await blurEl(btn);
		assert.ok(btn.querySelector("svg"));
	});

	it("clears keyboard-focus label on pointer press or mouse click and restores it on later keyboard focus", async () => {
		mounted = await mountStatsBar(23);
		const btn = getLearningButton(mounted.container);

		stubFocusMatches(btn, { focused: false, focusVisible: false });
		await focusEl(btn);
		assert.equal(btn.textContent?.trim(), "Hide");

		await pointerDown(btn);
		assert.equal(btn.textContent?.trim(), "23 min");

		await focusEl(btn);
		assert.equal(btn.textContent?.trim(), "23 min");
		await clickEl(btn, 1);
		await unhover(btn);
		assert.ok(btn.querySelector("svg"));

		await mouseDown(btn);
		await blurEl(btn);
		await focusEl(btn);
		assert.equal(btn.textContent?.trim(), "Show");

		await blurEl(btn);
		await mouseDown(btn);
		await clickEl(btn, 1);
		await focusEl(btn);
		assert.equal(btn.textContent?.trim(), "Hide");
	});
});
