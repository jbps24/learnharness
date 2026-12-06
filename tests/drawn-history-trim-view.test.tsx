import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { createRoot, type Root } from "react-dom/client";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { Chat } from "../components/chat.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";
import { drawStatusNeeded, initialDrawnStart, type LhMessage } from "../src/core/index.ts";

const dom = parseHTML("<!doctype html><html><head><style></style></head><body></body></html>");
(globalThis as Record<string, unknown>).window = dom.window;
(globalThis as Record<string, unknown>).document = dom.document;
(globalThis as Record<string, unknown>).HTMLElement = dom.window.HTMLElement;
(globalThis as Record<string, unknown>).Element = dom.window.Element;
(globalThis as Record<string, unknown>).Node = dom.window.Node;
(globalThis as Record<string, unknown>).Text = dom.window.Text;
(globalThis as Record<string, unknown>).Range = dom.window.Range;
(globalThis as Record<string, unknown>).Event = dom.window.Event;
(globalThis as Record<string, unknown>).CustomEvent = dom.window.CustomEvent;
(globalThis as Record<string, unknown>).KeyboardEvent = dom.window.KeyboardEvent;
(globalThis as Record<string, unknown>).MouseEvent = dom.window.MouseEvent;
(globalThis as Record<string, unknown>).getComputedStyle = () => ({ getPropertyValue: () => "", overflow: "visible" });
(globalThis as Record<string, unknown>).CSS = dom.window.CSS ?? { highlights: new Map() };

if (typeof globalThis.ResizeObserver === "undefined") {
	globalThis.ResizeObserver = class {
		observe() {}
		unobserve() {}
		disconnect() {}
	} as unknown as typeof ResizeObserver;
}
if (typeof globalThis.MutationObserver === "undefined") {
	globalThis.MutationObserver = class {
		observe() {}
		disconnect() {}
		takeRecords() { return []; }
	} as unknown as typeof MutationObserver;
}
if (typeof globalThis.requestAnimationFrame === "undefined") {
	globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0) as unknown as number;
	globalThis.cancelAnimationFrame = (id: number) => clearTimeout(id);
}
if (typeof dom.window.matchMedia !== "function") {
	dom.window.matchMedia = () => ({
		matches: false,
		media: "",
		onchange: null,
		addListener() {},
		removeListener() {},
		addEventListener() {},
		removeEventListener() {},
		dispatchEvent() { return false; },
	}) as unknown as MediaQueryList;
}
if (typeof dom.window.localStorage === "undefined") {
	const store = new Map<string, string>();
	const storage = {
		getItem: (k: string) => store.get(k) ?? null,
		setItem: (k: string, v: string) => { store.set(k, String(v)); },
		removeItem: (k: string) => { store.delete(k); },
		clear: () => { store.clear(); },
		key: (i: number) => Array.from(store.keys())[i] ?? null,
		get length() { return store.size; },
	};
	(globalThis as Record<string, unknown>).localStorage = storage;
	(globalThis as Record<string, unknown>).sessionStorage = storage;
}
if (typeof dom.window.Element.prototype.getAnimations !== "function") {
	(dom.window.Element.prototype as unknown as { getAnimations(): unknown[] }).getAnimations = () => [];
}
if (!dom.window.location) {
	(dom.window as unknown as Record<string, unknown>).location = { hash: "", pathname: "/", search: "", href: "http://localhost/" };
}
if (typeof dom.window.Element.prototype.scrollTo !== "function") {
	dom.window.Element.prototype.scrollTo = function () {};
}
if (typeof dom.window.Element.prototype.scrollIntoView !== "function") {
	dom.window.Element.prototype.scrollIntoView = function () {};
}
if (typeof dom.window.Element.prototype.getBoundingClientRect !== "function") {
	dom.window.Element.prototype.getBoundingClientRect = function () {
		return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON() {} } as DOMRect;
	};
}
if (typeof dom.window.HTMLElement.prototype.focus !== "function") {
	dom.window.HTMLElement.prototype.focus = function () {};
}

const makeUser = (id: string, text: string): LhMessage =>
	({ id, role: "user", content: text, timestamp: 1 }) as never;

const makeAssistant = (id: string, text: string): LhMessage =>
	({ id, role: "assistant", content: [{ type: "text", text }], timestamp: 2 }) as never;

function makeTwelveExchanges(bodySize = 200): LhMessage[] {
	const msgs: LhMessage[] = [];
	for (let i = 0; i < 12; i++) {
		msgs.push(makeUser(`trim-u-${i}`, `TRIM-USER-${i}: ${"x".repeat(bodySize)}`));
		msgs.push(makeAssistant(`trim-a-${i}`, `TRIM-ASSISTANT-${i}: ${"y".repeat(bodySize)}`));
	}
	return msgs;
}

const stubRouter: AppRouterInstance = {
	back() {},
	forward() {},
	refresh() {},
	push() {},
	replace() {},
	prefetch() {},
	bfcacheId: undefined as never,
};

function createNotifySource() {
	const handlers = new Map<string, Array<(data: string) => void>>();
	const connect = (): NotifySource => ({
		close() {},
		onOpen() {},
		onEvent(name, cb) {
			const list = handlers.get(name) ?? [];
			list.push(cb);
			handlers.set(name, list);
		},
	});
	const emit = (name: string, payload: unknown) => {
		const raw = JSON.stringify(payload);
		for (const cb of handlers.get(name) ?? []) cb(raw);
	};
	return { connect, emit };
}

const flushMicrotasks = () => new Promise<void>((resolve) => setTimeout(resolve, 10));

const findScroller = (container: HTMLElement): HTMLElement => {
	const log = container.querySelector('[role="log"]');
	assert.ok(log?.firstElementChild, "expected StickToBottom scroller element");
	return log.firstElementChild as HTMLElement;
};

describe("drawn-history trim view (plan 048 part 2)", () => {
	let container: HTMLElement;
	let root: Root | null = null;
	const originalFetch = globalThis.fetch;
	let serverMessages: LhMessage[] = [];

	beforeEach(() => {
		document.body.innerHTML = "";
		container = document.createElement("div");
		document.body.appendChild(container);
		serverMessages = [];
		Object.defineProperty(dom.window.HTMLElement.prototype, "scrollHeight", {
			configurable: true,
			get() { return (this as HTMLElement).textContent?.length ?? 0; },
		});
		Object.defineProperty(dom.window.HTMLElement.prototype, "clientHeight", {
			configurable: true,
			get() { return 100; },
		});
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = typeof input === "string" ? input : input.toString();
			if (url.startsWith("/api/jobs")) {
				return new Response(JSON.stringify({ jobs: [], turnInFlight: false }), { status: 200 });
			}
			if (url.startsWith("/api/models")) {
				return new Response(JSON.stringify({ providers: [], models: [], slots: {} }), { status: 200 });
			}
			if (url.startsWith("/api/settings")) {
				return new Response(JSON.stringify({ settings: {} }), { status: 200 });
			}
			if (url.endsWith("/stats")) {
				return new Response(JSON.stringify({ turns: [] }), { status: 200 });
			}
			if (url.endsWith("/side-chats")) {
				return new Response(JSON.stringify({ threads: [], answering: {} }), { status: 200 });
			}
			if (url.startsWith("/api/chats/")) {
				return new Response(JSON.stringify({ messages: serverMessages }), { status: 200 });
			}
			return new Response(JSON.stringify({}), { status: 200 });
		}) as typeof fetch;
	});

	afterEach(async () => {
		if (root) {
			await act(async () => {
				root!.unmount();
			});
			root = null;
		}
		delete (dom.window.HTMLElement.prototype as unknown as Record<string, unknown>).scrollHeight;
		delete (dom.window.HTMLElement.prototype as unknown as Record<string, unknown>).clientHeight;
		globalThis.fetch = originalFetch;
	});

	function mountChat(messages: LhMessage[], chatId = "chat-trim-test") {
		serverMessages = messages;
		const notify = createNotifySource();
		root = createRoot(container);
		act(() => {
			root!.render(
				<InteractionLayersProvider>
					<AppRouterContext.Provider value={stubRouter}>
						<PathnameContext.Provider value={`/chat/${chatId}`}>
							<ServerEventsProvider connect={notify.connect}>
								<Chat chatId={chatId} title="Trim Test" initialMessages={messages} />
							</ServerEventsProvider>
						</PathnameContext.Provider>
					</AppRouterContext.Provider>
				</InteractionLayersProvider>,
			);
		});
		return notify;
	}

	async function clickShowAll() {
		const btn = container.querySelector('[data-testid="earlier-show-all"]') as HTMLButtonElement | null;
		assert.ok(btn, "expected earlier-show-all button");
		await act(async () => {
			btn.click();
		});
	}

	async function scrollTo(scroller: HTMLElement, top: number) {
		(scroller as unknown as { scrollTop: number }).scrollTop = top;
		await act(async () => {
			scroller.dispatchEvent(new Event("scroll"));
		});
	}

	async function pushMessages(notify: ReturnType<typeof createNotifySource>, chatId: string, next: LhMessage[]) {
		serverMessages = next;
		await act(async () => {
			notify.emit("record-changed", { chatId });
			await flushMicrotasks();
		});
	}

	// plan 048 part 2: mounting trims nothing beyond the normal opening cut
	it("mounts with only the normal opening cut and trims nothing extra", () => {
		const messages = makeTwelveExchanges();
		assert.equal(initialDrawnStart(messages), 15);
		mountChat(messages, "chat-mount-cut");

		const findRoot = container.querySelector("[data-session-find-root]")!;
		const text = findRoot.textContent ?? "";
		assert.equal(text.includes("TRIM-USER-0:"), false);
		assert.equal(text.includes("TRIM-USER-7:"), false);
		assert.equal(text.includes("TRIM-ASSISTANT-7:"), true);
		assert.equal(text.includes("TRIM-ASSISTANT-11:"), true);
		assert.ok(findRoot.querySelector('[data-testid="earlier-show"]'));
	});

	// plan 048 part 2: after Show all, a new user message arriving at the bottom leaves only the newest exchanges drawn, and the divider is back
	it("trims back to the newest exchanges and restores the divider when a new user message arrives at the bottom after Show all", async () => {
		const chatId = "chat-trim-send";
		const messages = makeTwelveExchanges();
		const notify = mountChat(messages, chatId);
		await clickShowAll();

		const findRoot = container.querySelector("[data-session-find-root]")!;
		assert.equal((findRoot.textContent ?? "").includes("TRIM-USER-0:"), true);
		assert.equal(findRoot.querySelector('[data-testid="earlier-show"]'), null);

		const scroller = findScroller(container);
		await scrollTo(scroller, scroller.scrollHeight - scroller.clientHeight);

		await pushMessages(notify, chatId, [
			...messages,
			makeUser("trim-u-12", "TRIM-USER-12: new send"),
		]);

		const text = findRoot.textContent ?? "";
		assert.equal(text.includes("TRIM-USER-0:"), false);
		assert.equal(text.includes("TRIM-USER-12:"), true);
		assert.ok(findRoot.querySelector('[data-testid="earlier-show"]'));
	});

	// plan 048 part 2: a new assistant message alone trims nothing
	it("does not trim when only a new assistant message arrives", async () => {
		const chatId = "chat-trim-assistant";
		const messages = makeTwelveExchanges();
		const notify = mountChat(messages, chatId);
		await clickShowAll();

		const scroller = findScroller(container);
		await scrollTo(scroller, scroller.scrollHeight - scroller.clientHeight);

		await pushMessages(notify, chatId, [
			...messages,
			makeAssistant("trim-a-12", "TRIM-ASSISTANT-12: follow-up"),
		]);

		const findRoot = container.querySelector("[data-session-find-root]")!;
		assert.equal((findRoot.textContent ?? "").includes("TRIM-USER-0:"), true);
		assert.equal((findRoot.textContent ?? "").includes("TRIM-ASSISTANT-12:"), true);
		assert.equal(findRoot.querySelector('[data-testid="earlier-show"]'), null);
	});

	// plan 048 part 2: with isAtBottom false, nothing is trimmed
	it("does not trim when isAtBottom is false", async () => {
		const chatId = "chat-trim-scrolled-up";
		const messages = makeTwelveExchanges();
		const notify = mountChat(messages, chatId);
		await clickShowAll();

		const scroller = findScroller(container);
		await scrollTo(scroller, 0);

		await pushMessages(notify, chatId, [
			...messages,
			makeUser("trim-u-12", "TRIM-USER-12: while scrolled up"),
		]);

		const findRoot = container.querySelector("[data-session-find-root]")!;
		assert.equal((findRoot.textContent ?? "").includes("TRIM-USER-0:"), true);
		assert.equal((findRoot.textContent ?? "").includes("TRIM-USER-12:"), true);
		assert.equal(findRoot.querySelector('[data-testid="earlier-show"]'), null);
	});

	// plan 048 part 2: with Find open, nothing is trimmed; once Find is closed, the next send trims
	it("does not trim while Find is open, and trims on the next send after Find is closed", async () => {
		const chatId = "chat-trim-find";
		const messages = makeTwelveExchanges();
		const notify = mountChat(messages, chatId);
		await clickShowAll();

		const scroller = findScroller(container);
		await scrollTo(scroller, scroller.scrollHeight - scroller.clientHeight);

		const findOpenBtn = container.querySelector('[data-testid="find-open"]') as HTMLButtonElement;
		assert.ok(findOpenBtn, "expected find-open button");
		await act(async () => {
			findOpenBtn.click();
		});
		assert.ok(container.querySelector('[data-testid="session-find"]'), "expected Find dropdown to open");

		const afterFirstSend = [
			...messages,
			makeUser("trim-u-12", "TRIM-USER-12: while find open"),
		];
		await pushMessages(notify, chatId, afterFirstSend);

		const findRoot = container.querySelector("[data-session-find-root]")!;
		assert.equal((findRoot.textContent ?? "").includes("TRIM-USER-0:"), true);
		assert.equal(findRoot.querySelector('[data-testid="earlier-show"]'), null);

		const closeFindBtn = container.querySelector('[aria-label="Close Find (Esc)"]') as HTMLButtonElement;
		assert.ok(closeFindBtn, "expected Close Find button");
		await act(async () => {
			closeFindBtn.click();
		});
		assert.equal(container.querySelector('[data-testid="session-find"]'), null);
		// A send seen while Find was open is not trimmed retroactively on close.
		assert.equal((findRoot.textContent ?? "").includes("TRIM-USER-0:"), true);

		await pushMessages(notify, chatId, [
			...afterFirstSend,
			makeAssistant("trim-a-12", "TRIM-ASSISTANT-12: reply"),
			makeUser("trim-u-13", "TRIM-USER-13: after find closed"),
		]);

		assert.equal((findRoot.textContent ?? "").includes("TRIM-USER-0:"), false);
		assert.equal((findRoot.textContent ?? "").includes("TRIM-USER-13:"), true);
		assert.ok(findRoot.querySelector('[data-testid="earlier-show"]'));
	});

	// plan 048 part 2 / decision 5: never trim while an open side question's source message would be trimmed
	it("does not trim while an open side question's source would be trimmed, and trims once it is closed", async () => {
		const chatId = "chat-trim-side";
		const messages = makeTwelveExchanges();
		const notify = mountChat(messages, chatId);
		await clickShowAll();

		const entry = container.querySelector('[data-testid="side-conversation-button"]') as HTMLButtonElement | null;
		assert.ok(entry, "expected a side-conversation entry on an early message");
		await act(async () => {
			entry.click();
		});
		assert.ok(
			document.querySelector('[data-testid="side-thread-panel"], [data-testid="side-thread-popover"]'),
			"expected the side question to be open",
		);

		const scroller = findScroller(container);
		await scrollTo(scroller, scroller.scrollHeight - scroller.clientHeight);

		const afterFirstSend = [...messages, makeUser("trim-u-12", "TRIM-USER-12: while side question open")];
		await pushMessages(notify, chatId, afterFirstSend);

		const findRoot = container.querySelector("[data-session-find-root]")!;
		assert.equal((findRoot.textContent ?? "").includes("TRIM-ASSISTANT-0:"), true);
		assert.equal(findRoot.querySelector('[data-testid="earlier-show"]'), null);

		const close = document.querySelector('[aria-label="Close side conversation"]') as HTMLButtonElement | null;
		assert.ok(close, "expected the close button of the side question");
		await act(async () => {
			close.click();
		});
		await scrollTo(scroller, scroller.scrollHeight - scroller.clientHeight);

		await pushMessages(notify, chatId, [
			...afterFirstSend,
			makeAssistant("trim-a-12", "TRIM-ASSISTANT-12: reply"),
			makeUser("trim-u-13", "TRIM-USER-13: after side question closed"),
		]);

		assert.equal((findRoot.textContent ?? "").includes("TRIM-ASSISTANT-0:"), false);
		assert.equal((findRoot.textContent ?? "").includes("TRIM-USER-13:"), true);
		assert.ok(findRoot.querySelector('[data-testid="earlier-show"]'));
	});

	// plan 048 part 2 / decision 5: never trim while "Drawing earlier history…" shows
	it("does not trim while Drawing earlier history is showing", async () => {
		const chatId = "chat-trim-drawing";
		const messages = makeTwelveExchanges(8000);
		const start = initialDrawnStart(messages);
		assert.ok(drawStatusNeeded(messages, 0, start), "fixture must be big enough to show the draw status");
		const next = [
			...messages,
			makeUser("trim-u-12", "TRIM-USER-12: earlier send"),
			makeAssistant("trim-a-12", "TRIM-ASSISTANT-12: reply"),
			makeUser("trim-u-13", "TRIM-USER-13: while drawing"),
		];
		assert.ok(initialDrawnStart(next) > start, "a trim must have something to move");
		const firstDrawn = messages[start]!;
		const marker = (firstDrawn.role === "user" ? firstDrawn.content : "") as string;
		const markerText = marker || (firstDrawn.role === "assistant"
			? ((firstDrawn.content as Array<{ type: string; text?: string }>)[0]?.text ?? "") : "");
		const probe = markerText.slice(0, markerText.indexOf(":") + 1);
		assert.ok(probe.startsWith("TRIM-"), "expected a probe for the first drawn message");

		const notify = mountChat(messages, chatId);
		const findRoot = container.querySelector("[data-session-find-root]")!;
		assert.equal((findRoot.textContent ?? "").includes(probe), true);

		const originalRaf = globalThis.requestAnimationFrame;
		globalThis.requestAnimationFrame = () => 0;
		try {
			await act(async () => {
				window.dispatchEvent(new CustomEvent("lh:draw-to-message", { detail: { messageId: "trim-u-0" } }));
			});
			assert.ok((container.textContent ?? "").includes("Drawing earlier history"), "expected the draw status");

			const scroller = findScroller(container);
			await scrollTo(scroller, scroller.scrollHeight - scroller.clientHeight);
			await pushMessages(notify, chatId, next);

			assert.equal((findRoot.textContent ?? "").includes(probe), true);
			assert.equal((findRoot.textContent ?? "").includes("TRIM-USER-13:"), true);
		} finally {
			globalThis.requestAnimationFrame = originalRaf;
		}
	});

	// plan 048 part 2: the distance to the bottom is the same before and after a trim, and stopScroll is not called by it
	it("preserves distance to the bottom after a trim without calling stopScroll", async () => {
		const chatId = "chat-trim-distance";
		const messages = makeTwelveExchanges();
		const notify = mountChat(messages, chatId);
		await clickShowAll();

		const scroller = findScroller(container);
		const distanceBefore = 10;
		await scrollTo(scroller, scroller.scrollHeight - scroller.clientHeight - distanceBefore);
		assert.equal(container.querySelector("button.bottom-full"), null, "expected isAtBottom true before trim");

		const heightBefore = scroller.scrollHeight;
		await pushMessages(notify, chatId, [
			...messages,
			makeUser("trim-u-12", "TRIM-USER-12: keep distance"),
		]);

		assert.ok(scroller.scrollHeight < heightBefore, "expected trim to reduce scrollHeight");
		const distanceAfter = scroller.scrollHeight - scroller.clientHeight - (scroller as unknown as { scrollTop: number }).scrollTop;
		assert.equal(distanceAfter, distanceBefore);
		assert.equal(container.querySelector("button.bottom-full"), null, "stopScroll must not be called by a trim");
	});
});
