import React, { act, createRef } from "react";
(globalThis as Record<string, unknown>).React = React;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { createRoot, type Root } from "react-dom/client";
import { drawnBoundaries, type LhMessage, type SideChatThread } from "../src/core/index.ts";
import { SessionFind } from "../components/session-find.tsx";
import type { SessionScrollContext } from "../components/session-navigation.tsx";

const dom = parseHTML("<!doctype html><html><head><style></style></head><body></body></html>");
const g = globalThis as Record<string, unknown>;
g.window = dom.window;
g.document = dom.document;
g.HTMLElement = dom.window.HTMLElement;
g.Element = dom.window.Element;
g.Node = dom.window.Node;
g.Event = dom.window.Event;
g.CustomEvent = dom.window.CustomEvent;
g.KeyboardEvent = dom.window.KeyboardEvent;
g.CSS = dom.window.CSS ?? { highlights: new Map() };
if (!g.requestAnimationFrame) {
	g.requestAnimationFrame = (cb: (time: number) => void) => setTimeout(() => cb(Date.now()), 0);
	g.cancelAnimationFrame = (id: ReturnType<typeof setTimeout>) => clearTimeout(id);
}
if (!g.MutationObserver) {
	g.MutationObserver = class {
		observe() {}
		disconnect() {}
	};
}

function buildEightExchanges(): LhMessage[] {
	const messages: LhMessage[] = [];
	for (let k = 1; k <= 8; k++) {
		messages.push({
			id: `u${k}`,
			role: "user",
			content: `alpha ${k}`,
			timestamp: k * 100,
		} as never);
		messages.push({
			id: `a${k}`,
			role: "assistant",
			content: [{ type: "text", text: `reply alpha ${k}` }],
			timestamp: k * 100 + 50,
		} as never);
	}
	return messages;
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("session-find-scope", () => {
	let root: Root | null = null;
	let container: HTMLDivElement | null = null;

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

	async function mountFind(props: {
		messages: readonly LhMessage[];
		sideThreads?: readonly SideChatThread[];
		drawnStart: number;
	}) {
		container = document.createElement("div");
		const scopeEl = document.createElement("div");
		document.body.append(container, scopeEl);
		const scopeRef = createRef<HTMLDivElement>();
		(scopeRef as { current: HTMLDivElement | null }).current = scopeEl;
		const scrollContextRef = createRef<SessionScrollContext>();
		root = createRoot(container);

		const render = async (next: typeof props) => {
			await act(async () => {
				root!.render(
					<SessionFind
						scopeRef={scopeRef}
						scrollContextRef={scrollContextRef}
						messages={next.messages}
						sideThreads={next.sideThreads ?? []}
						dock={false}
						drawnStart={next.drawnStart}
					/>,
				);
			});
		};

		await render(props);
		return { render };
	}

	async function openAndType(query: string) {
		const openBtn = container!.querySelector<HTMLButtonElement>('[data-testid="find-open"]');
		if (openBtn && openBtn.getAttribute("aria-expanded") !== "true") {
			await act(async () => {
				openBtn.click();
			});
		}
		const input = container!.querySelector<HTMLInputElement>('input[aria-label="Find in session"]')!;
		await act(async () => {
			input.value = query;
			input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
		});
		await act(async () => {
			await pause(250);
		});
	}

	// plan 047 part 1: hint reads "Searching the last N exchanges · scroll up to search further" (singular "exchange" when N is 1) while drawnStart > 0 and is absent when drawnStart = 0
	it("shows scope hint for drawnStart > 0 (plural and singular) and hides it for drawnStart = 0", async () => {
		const messages = buildEightExchanges();
		const boundaries = drawnBoundaries(messages);
		const start5Back = boundaries[boundaries.length - 5]!;
		const start1Back = boundaries[boundaries.length - 1]!;

		const { render } = await mountFind({ messages, drawnStart: start5Back });
		await act(async () => {
			container!.querySelector<HTMLButtonElement>('[data-testid="find-open"]')!.click();
		});

		const hint5 = container!.querySelector('[data-testid="find-scope-hint"]');
		assert.equal(hint5?.textContent?.trim(), "Searching the last 5 exchanges · scroll up to search further");

		await render({ messages, drawnStart: start1Back });
		const hint1 = container!.querySelector('[data-testid="find-scope-hint"]');
		assert.equal(hint1?.textContent?.trim(), "Searching the last 1 exchange · scroll up to search further");

		await render({ messages, drawnStart: 0 });
		assert.equal(container!.querySelector('[data-testid="find-scope-hint"]'), null);
	});

	// plan 047 part 1: when more history is drawn while a query is open, newly drawn hits appear without retyping
	it("re-rendering with smaller drawnStart while a query is applied adds newly drawn hits without retyping", async () => {
		const messages = buildEightExchanges();
		const boundaries = drawnBoundaries(messages);
		const start5Back = boundaries[boundaries.length - 5]!; // index 7 (a4) -> 9 hits for "alpha"
		const startAll = 0; // 16 hits for "alpha"

		const { render } = await mountFind({ messages, drawnStart: start5Back });
		await openAndType("alpha");

		assert.equal(container!.querySelectorAll('[data-testid="find-hit"]').length, 9);

		await render({ messages, drawnStart: startAll });
		assert.equal(container!.querySelectorAll('[data-testid="find-hit"]').length, 16);
	});

	// plan 047 part 1: units memo depends on open, applied !== "", messages, sideThreads, dock, and drawnStart, not the query text
	it("changing only the query text does not re-run findUnits", async () => {
		const messages = buildEightExchanges();
		let sideThreadReads = 0;
		const sideThreads = new Proxy([] as SideChatThread[], {
			get(target, prop, receiver) {
				if (prop === Symbol.iterator) sideThreadReads++;
				return Reflect.get(target, prop, receiver);
			},
		});

		await mountFind({ messages, sideThreads, drawnStart: 0 });
		await openAndType("alpha");
		const readsAfterFirstQuery = sideThreadReads;
		assert.ok(readsAfterFirstQuery > 0);

		await openAndType("alpha 6");
		assert.equal(sideThreadReads, readsAfterFirstQuery);
	});
});
