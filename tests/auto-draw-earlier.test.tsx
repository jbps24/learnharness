/**
 * Plan 047 part 2 — auto-draw earlier history on learner's upward scroll.
 */
import React, { act, useRef, type ReactNode } from "react";
(globalThis as Record<string, unknown>).React = React;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { useAutoDrawEarlier } from "../components/use-auto-draw-earlier.ts";
import { Chat } from "../components/chat.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";

const connectStub = (): NotifySource => ({ close() {}, onOpen() {}, onEvent() {} });
import { AppearanceProvider } from "../components/settings/appearance.tsx";
import { BUILTIN_THEMES, type LhMessage } from "../src/core/index.ts";

interface Rect {
	top: number;
	bottom: number;
	left: number;
	right: number;
	width: number;
	height: number;
}

function makeRect(top: number, bottom: number): DOMRect {
	const rect: Rect = {
		top,
		bottom,
		left: 0,
		right: 600,
		width: 600,
		height: Math.max(0, bottom - top),
	};
	return { ...rect, x: 0, y: top, toJSON: () => rect } as DOMRect;
}

function installDom() {
	const dom = parseHTML("<!doctype html><html><head></head><body></body></html>");
	const g = globalThis as Record<string, unknown>;
	g.window = dom.window;
	g.document = dom.document;
	Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true, writable: true });
	g.HTMLElement = dom.window.HTMLElement;
	g.Element = dom.window.Element;
	g.Node = dom.window.Node;
	g.Event = dom.window.Event;
	g.CustomEvent = dom.window.CustomEvent;
	g.Text = dom.window.Text;
	g.Range = dom.window.Range;
	g.KeyboardEvent = dom.window.KeyboardEvent;
	g.MouseEvent = dom.window.MouseEvent;
	g.getComputedStyle = () => ({ getPropertyValue: () => "", overflow: "visible" });
	g.CSS = dom.window.CSS ?? { highlights: new Map() };
	if (!dom.window.location) {
		(dom.window as unknown as Record<string, unknown>).location = {
			hash: "",
			pathname: "/",
			search: "",
			href: "http://localhost/",
		};
	}
	if (!g.requestAnimationFrame) {
		g.requestAnimationFrame = (cb: (t: number) => void) => setTimeout(() => cb(Date.now()), 0);
	}
	if (!g.cancelAnimationFrame) {
		g.cancelAnimationFrame = (id: ReturnType<typeof setTimeout>) => clearTimeout(id);
	}
	if (!g.ResizeObserver) {
		g.ResizeObserver = class {
			observe() {}
			unobserve() {}
			disconnect() {}
		};
	}
	if (!g.MutationObserver) {
		g.MutationObserver = class {
			observe() {}
			disconnect() {}
			takeRecords() {
				return [];
			}
		};
	}
	if (!g.matchMedia) {
		g.matchMedia = () => ({
			matches: false,
			media: "",
			onchange: null,
			addListener() {},
			removeListener() {},
			addEventListener() {},
			removeEventListener() {},
			dispatchEvent() {
				return false;
			},
		});
	}
	if (!g.EventSource) {
		g.EventSource = class {
			addEventListener() {}
			removeEventListener() {}
			close() {}
		};
	}
	if (!g.localStorage) {
		const store = new Map<string, string>();
		g.localStorage = {
			getItem: (k: string) => store.get(k) ?? null,
			setItem: (k: string, v: string) => store.set(k, v),
			removeItem: (k: string) => store.delete(k),
			clear: () => store.clear(),
			key: (i: number) => [...store.keys()][i] ?? null,
			get length() {
				return store.size;
			},
		};
	}
	const proto = dom.window.HTMLElement.prototype as unknown as {
		scrollTo?: () => void;
		scrollIntoView?: () => void;
	};
	if (!proto.scrollTo) proto.scrollTo = () => {};
	if (!proto.scrollIntoView) proto.scrollIntoView = () => {};
	(dom.window.Element.prototype as unknown as { getAnimations?: () => unknown[] }).getAnimations ??= () => [];
	return dom;
}

function dispatchDomEvent(target: EventTarget, type: string, props: Record<string, unknown> = {}, bubbles = true): void {
	const ev = new (globalThis.Event as typeof Event)(type, { bubbles, cancelable: true });
	Object.assign(ev, props);
	target.dispatchEvent(ev);
}

interface HarnessProps {
	enabled: boolean;
	onDraw: () => void;
	scrollerRect: DOMRect;
	dividerRect: DOMRect;
	dividerKey?: string;
}

function HookHarness({ enabled, onDraw, scrollerRect, dividerRect, dividerKey = "a" }: HarnessProps) {
	const scrollerRef = useRef<HTMLDivElement | null>(null);
	const dividerRef = useRef<HTMLDivElement | null>(null);
	useAutoDrawEarlier({ scrollerRef, dividerRef, enabled, onDraw });

	return (
		<div
			data-testid="scroller"
			tabIndex={0}
			ref={(el) => {
				scrollerRef.current = el;
				if (el) el.getBoundingClientRect = () => scrollerRect;
			}}
		>
			<div
				key={dividerKey}
				data-testid="divider"
				ref={(el) => {
					dividerRef.current = el;
					if (el) el.getBoundingClientRect = () => dividerRect;
				}}
			/>
			<textarea data-testid="editor" />
		</div>
	);
}

describe("useAutoDrawEarlier — wheel intent and overlap", () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		installDom();
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(async () => {
		await act(async () => {
			root.unmount();
		});
		container.remove();
	});

	// plan 047 part 2: a wheel with deltaY < 0 while the divider overlaps the scroller calls onDraw once
	it("calls onDraw once on wheel with deltaY < 0 when divider overlaps scroller", async () => {
		let calls = 0;
		await act(async () => {
			root.render(
				<HookHarness
					enabled={true}
					onDraw={() => {
						calls++;
					}}
					scrollerRect={makeRect(100, 500)}
					dividerRect={makeRect(120, 150)}
				/>,
			);
		});
		const scroller = container.querySelector('[data-testid="scroller"]')!;
		await act(async () => {
			dispatchDomEvent(scroller, "wheel", { deltaY: -40 });
		});
		assert.equal(calls, 1);
	});

	// plan 047 part 2: a wheel with deltaY > 0 does not call onDraw
	it("does not call onDraw on wheel with deltaY > 0", async () => {
		let calls = 0;
		await act(async () => {
			root.render(
				<HookHarness
					enabled={true}
					onDraw={() => {
						calls++;
					}}
					scrollerRect={makeRect(100, 500)}
					dividerRect={makeRect(120, 150)}
				/>,
			);
		});
		const scroller = container.querySelector('[data-testid="scroller"]')!;
		await act(async () => {
			dispatchDomEvent(scroller, "wheel", { deltaY: 40 });
		});
		assert.equal(calls, 0);
	});

	// plan 047 part 2: a wheel up while the divider does not overlap the scroller visible box does not call onDraw
	it("does not call onDraw on wheel up when divider is above or below scroller visible box", async () => {
		let calls = 0;
		await act(async () => {
			root.render(
				<HookHarness
					enabled={true}
					onDraw={() => {
						calls++;
					}}
					scrollerRect={makeRect(100, 500)}
					dividerRect={makeRect(40, 99)}
				/>,
			);
		});
		const scroller = container.querySelector('[data-testid="scroller"]')!;
		await act(async () => {
			dispatchDomEvent(scroller, "wheel", { deltaY: -40 });
		});
		assert.equal(calls, 0);

		await act(async () => {
			root.render(
				<HookHarness
					enabled={true}
					onDraw={() => {
						calls++;
					}}
					scrollerRect={makeRect(100, 500)}
					dividerRect={makeRect(501, 540)}
				/>,
			);
		});
		await act(async () => {
			dispatchDomEvent(scroller, "wheel", { deltaY: -40 });
		});
		assert.equal(calls, 0);
	});

	// plan 047 part 2: overlap holds when divider bottom >= scroller top and divider top <= scroller bottom
	it("calls onDraw when divider bottom equals scroller top", async () => {
		let calls = 0;
		await act(async () => {
			root.render(
				<HookHarness
					enabled={true}
					onDraw={() => {
						calls++;
					}}
					scrollerRect={makeRect(100, 500)}
					dividerRect={makeRect(70, 100)}
				/>,
			);
		});
		const scroller = container.querySelector('[data-testid="scroller"]')!;
		await act(async () => {
			dispatchDomEvent(scroller, "wheel", { deltaY: -40 });
		});
		assert.equal(calls, 1);
	});
});

describe("useAutoDrawEarlier — touch intent", () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		installDom();
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(async () => {
		await act(async () => {
			root.unmount();
		});
		container.remove();
	});

	// plan 047 part 2: a touchmove whose finger moves down (content moves up) calls onDraw
	it("calls onDraw when finger moves down during touchmove, and not when finger moves up", async () => {
		let calls = 0;
		await act(async () => {
			root.render(
				<HookHarness
					enabled={true}
					onDraw={() => {
						calls++;
					}}
					scrollerRect={makeRect(100, 500)}
					dividerRect={makeRect(120, 150)}
				/>,
			);
		});
		const scroller = container.querySelector('[data-testid="scroller"]')!;
		await act(async () => {
			dispatchDomEvent(scroller, "touchstart", { touches: [{ clientY: 200 }] });
			dispatchDomEvent(scroller, "touchmove", { touches: [{ clientY: 160 }] });
		});
		assert.equal(calls, 0);

		await act(async () => {
			dispatchDomEvent(scroller, "touchstart", { touches: [{ clientY: 160 }] });
			dispatchDomEvent(scroller, "touchmove", { touches: [{ clientY: 220 }] });
		});
		assert.equal(calls, 1);
	});
});

describe("useAutoDrawEarlier — scrollbar drag vs programmatic scroll", () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		installDom();
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(async () => {
		mock.timers.reset();
		await act(async () => {
			root.unmount();
		});
		container.remove();
	});

	// plan 047 part 2: a scroll event that lowers scrollTop with no pointerdown before it does not call onDraw
	it("does not call onDraw on programmatic scroll lowering scrollTop without prior pointerdown", async () => {
		let calls = 0;
		await act(async () => {
			root.render(
				<HookHarness
					enabled={true}
					onDraw={() => {
						calls++;
					}}
					scrollerRect={makeRect(100, 500)}
					dividerRect={makeRect(120, 150)}
				/>,
			);
		});
		const scroller = container.querySelector('[data-testid="scroller"]') as HTMLElement;
		scroller.scrollTop = 200;
		await act(async () => {
			dispatchDomEvent(scroller, "scroll", {}, false);
		});
		scroller.scrollTop = 100;
		await act(async () => {
			dispatchDomEvent(scroller, "scroll", {}, false);
		});
		assert.equal(calls, 0);
	});

	// plan 047 part 2: only a pointerdown on the scroller itself arms the scrollbar-drag window, not one on a descendant
	it("does not call onDraw when pointerdown was on a descendant of the scroller", async () => {
		let calls = 0;
		await act(async () => {
			root.render(
				<HookHarness
					enabled={true}
					onDraw={() => {
						calls++;
					}}
					scrollerRect={makeRect(100, 500)}
					dividerRect={makeRect(120, 150)}
				/>,
			);
		});
		const scroller = container.querySelector('[data-testid="scroller"]') as HTMLElement;
		const divider = container.querySelector('[data-testid="divider"]') as HTMLElement;
		scroller.scrollTop = 300;
		await act(async () => {
			dispatchDomEvent(scroller, "scroll", {}, false);
		});
		await act(async () => {
			dispatchDomEvent(divider, "pointerdown");
		});
		scroller.scrollTop = 200;
		await act(async () => {
			dispatchDomEvent(scroller, "scroll", {}, false);
		});
		assert.equal(calls, 0);
	});

	// plan 047 part 2: a scroll lowering scrollTop within 1000 ms after pointerdown on the scroller calls onDraw; after 1000 ms does not
	it("calls onDraw on scroll lowering scrollTop within 1000 ms of pointerdown on scroller, but not after 1000 ms", async () => {
		let calls = 0;
		await act(async () => {
			root.render(
				<HookHarness
					enabled={true}
					onDraw={() => {
						calls++;
					}}
					scrollerRect={makeRect(100, 500)}
					dividerRect={makeRect(120, 150)}
				/>,
			);
		});
		const scroller = container.querySelector('[data-testid="scroller"]') as HTMLElement;
		scroller.scrollTop = 300;
		await act(async () => {
			dispatchDomEvent(scroller, "scroll", {}, false);
		});

		mock.timers.enable({ apis: ["setTimeout", "Date"] });
		await act(async () => {
			dispatchDomEvent(scroller, "pointerdown");
		});
		mock.timers.tick(1001);
		scroller.scrollTop = 250;
		await act(async () => {
			dispatchDomEvent(scroller, "scroll", {}, false);
		});
		assert.equal(calls, 0);

		await act(async () => {
			dispatchDomEvent(scroller, "pointerdown");
		});
		mock.timers.tick(500);
		scroller.scrollTop = 200;
		await act(async () => {
			dispatchDomEvent(scroller, "scroll", {}, false);
		});
		assert.equal(calls, 1);
	});
});

describe("useAutoDrawEarlier — keyboard intent", () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		installDom();
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(async () => {
		await act(async () => {
			root.unmount();
		});
		container.remove();
	});

	// plan 047 part 2: ArrowUp, PageUp, Home, or Shift+Space keydown with divider visible calls onDraw
	it("calls onDraw on ArrowUp, PageUp, Home, and Shift+Space when divider is visible", async () => {
		for (const init of [
			{ key: "ArrowUp", shiftKey: false },
			{ key: "PageUp", shiftKey: false },
			{ key: "Home", shiftKey: false },
			{ key: " ", shiftKey: true },
		]) {
			let calls = 0;
			await act(async () => {
				root.render(
					<HookHarness
						enabled={true}
						onDraw={() => {
							calls++;
						}}
						scrollerRect={makeRect(100, 500)}
						dividerRect={makeRect(120, 150)}
					/>,
				);
			});
			const scroller = container.querySelector('[data-testid="scroller"]') as HTMLElement;
			scroller.focus();
			await act(async () => {
				dispatchDomEvent(scroller, "keydown", init);
			});
			assert.equal(calls, 1, `expected ${init.key} (shift=${init.shiftKey}) to call onDraw`);
			await act(async () => {
				root.unmount();
			});
			root = createRoot(container);
		}
	});

	// plan 047 part 2: Space without Shift scrolls down, so it is not upward intent
	it("does not call onDraw on unshifted Space", async () => {
		let calls = 0;
		await act(async () => {
			root.render(
				<HookHarness
					enabled={true}
					onDraw={() => {
						calls++;
					}}
					scrollerRect={makeRect(100, 500)}
					dividerRect={makeRect(120, 150)}
				/>,
			);
		});
		const scroller = container.querySelector('[data-testid="scroller"]') as HTMLElement;
		scroller.focus();
		await act(async () => {
			dispatchDomEvent(scroller, "keydown", { key: " ", shiftKey: false });
		});
		assert.equal(calls, 0);
	});

	// plan 047 part 2: ArrowUp while an editable element (textarea) is focused does not call onDraw
	it("does not call onDraw on ArrowUp while a textarea is focused", async () => {
		let calls = 0;
		await act(async () => {
			root.render(
				<HookHarness
					enabled={true}
					onDraw={() => {
						calls++;
					}}
					scrollerRect={makeRect(100, 500)}
					dividerRect={makeRect(120, 150)}
				/>,
			);
		});
		// A plain DOM textarea (not React-managed) so React's change plugin does not trip on linkedom.
		const scroller = container.querySelector('[data-testid="scroller"]') as HTMLElement;
		const textarea = document.createElement("textarea");
		scroller.appendChild(textarea);
		textarea.focus();
		await act(async () => {
			dispatchDomEvent(textarea, "keydown", { key: "ArrowUp", shiftKey: false });
		});
		assert.equal(calls, 0);
	});
});

describe("useAutoDrawEarlier — single-fire, re-arming, disabled, and unmount", () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		installDom();
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(async () => {
		await act(async () => {
			root.unmount();
		});
		container.remove();
	});

	// plan 047 part 2: calls onDraw once until enabled goes false then true again
	it("fires once per cycle and re-arms after enabled goes false then true", async () => {
		let calls = 0;
		const onDraw = () => {
			calls++;
		};
		await act(async () => {
			root.render(
				<HookHarness
					enabled={true}
					onDraw={onDraw}
					scrollerRect={makeRect(100, 500)}
					dividerRect={makeRect(120, 150)}
				/>,
			);
		});
		const scroller = container.querySelector('[data-testid="scroller"]')!;
		await act(async () => {
			dispatchDomEvent(scroller, "wheel", { deltaY: -40 });
			dispatchDomEvent(scroller, "wheel", { deltaY: -40 });
		});
		assert.equal(calls, 1);

		await act(async () => {
			root.render(
				<HookHarness
					enabled={false}
					onDraw={onDraw}
					scrollerRect={makeRect(100, 500)}
					dividerRect={makeRect(120, 150)}
				/>,
			);
		});
		await act(async () => {
			root.render(
				<HookHarness
					enabled={true}
					onDraw={onDraw}
					scrollerRect={makeRect(100, 500)}
					dividerRect={makeRect(120, 150)}
				/>,
			);
		});
		await act(async () => {
			dispatchDomEvent(scroller, "wheel", { deltaY: -40 });
		});
		assert.equal(calls, 2);
	});

	// plan 047 part 2: changing the divider element re-arms onDraw
	it("re-arms when the divider element changes", async () => {
		let calls = 0;
		const onDraw = () => {
			calls++;
		};
		await act(async () => {
			root.render(
				<HookHarness
					enabled={true}
					onDraw={onDraw}
					scrollerRect={makeRect(100, 500)}
					dividerRect={makeRect(120, 150)}
					dividerKey="first"
				/>,
			);
		});
		const scroller = container.querySelector('[data-testid="scroller"]')!;
		await act(async () => {
			dispatchDomEvent(scroller, "wheel", { deltaY: -40 });
		});
		assert.equal(calls, 1);

		await act(async () => {
			root.render(
				<HookHarness
					enabled={true}
					onDraw={onDraw}
					scrollerRect={makeRect(100, 500)}
					dividerRect={makeRect(120, 150)}
					dividerKey="second"
				/>,
			);
		});
		await act(async () => {
			dispatchDomEvent(scroller, "wheel", { deltaY: -40 });
		});
		assert.equal(calls, 2);
	});

	// plan 047 part 2: enabled false never calls onDraw
	it("never calls onDraw when enabled is false", async () => {
		let calls = 0;
		await act(async () => {
			root.render(
				<HookHarness
					enabled={false}
					onDraw={() => {
						calls++;
					}}
					scrollerRect={makeRect(100, 500)}
					dividerRect={makeRect(120, 150)}
				/>,
			);
		});
		const scroller = container.querySelector('[data-testid="scroller"]')!;
		await act(async () => {
			dispatchDomEvent(scroller, "wheel", { deltaY: -40 });
		});
		assert.equal(calls, 0);
	});

	// plan 047 part 2: unmount removes every listener
	it("removes every listener on unmount", async () => {
		let calls = 0;
		await act(async () => {
			root.render(
				<HookHarness
					enabled={true}
					onDraw={() => {
						calls++;
					}}
					scrollerRect={makeRect(100, 500)}
					dividerRect={makeRect(120, 150)}
				/>,
			);
		});
		const scroller = container.querySelector('[data-testid="scroller"]')!;
		await act(async () => {
			root.unmount();
		});
		dispatchDomEvent(scroller, "wheel", { deltaY: -40 });
		assert.equal(calls, 0);
	});
});

function makeTwelveExchanges(): LhMessage[] {
	const out: LhMessage[] = [];
	for (let i = 0; i < 12; i++) {
		out.push({ id: `u-${i}`, role: "user", content: `Exchange ${i} question`, timestamp: i * 2 + 1 } as never);
		out.push({
			id: `a-${i}`,
			role: "assistant",
			content: [{ type: "text", text: `Exchange ${i} answer` }],
			timestamp: i * 2 + 2,
		} as never);
	}
	return out;
}

describe("Chat — auto-draw earlier on wheel-up", () => {
	let container: HTMLDivElement;
	let root: Root;
	let origFetch: typeof globalThis.fetch;

	beforeEach(() => {
		installDom();
		origFetch = globalThis.fetch;
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = typeof input === "string" ? input : input.toString();
			const body = url.startsWith("/api/jobs")
				? { jobs: [], turnInFlight: false }
				: url.startsWith("/api/models")
					? { providers: [], models: [], slots: {} }
					: url.startsWith("/api/settings")
						? { settings: {} }
						: url.endsWith("/stats")
							? { turns: [] }
							: url.endsWith("/side-chats")
								? { threads: [] }
								: {};
			return new Response(JSON.stringify(body), { status: 200 });
		}) as typeof fetch;
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(async () => {
		globalThis.fetch = origFetch;
		await act(async () => {
			root.unmount();
		});
		container.remove();
	});

	// plan 047 part 2: in Chat, a session with 12 exchanges opens with 5 drawn; wheel-up with divider in view draws the 5 before them and scroll offset grows by added height
	it("opens 12 exchanges with 5 drawn, and wheel-up draws 5 more while keeping scroll offset", async () => {
		const router: AppRouterInstance = {
			back() {},
			forward() {},
			refresh() {},
			push() {},
			replace() {},
			prefetch() {},
			bfcacheId: "",
		};
		const messages = makeTwelveExchanges();
		const wrapper = (children: ReactNode) => (
			<AppRouterContext.Provider value={router}>
				<AppearanceProvider initialAppearance={undefined} initialTheme={BUILTIN_THEMES[0]!}>
					<InteractionLayersProvider>
						<ServerEventsProvider connect={connectStub}>{children}</ServerEventsProvider>
					</InteractionLayersProvider>
				</AppearanceProvider>
			</AppRouterContext.Provider>
		);

		await act(async () => {
			root.render(wrapper(<Chat chatId="c-auto-draw" title="Auto draw" initialMessages={messages} />));
		});

		const divider = container.querySelector('[data-testid="earlier-history-divider"]') as HTMLElement | null;
		assert.ok(divider, "expected EarlierHistoryDivider on open with 12 exchanges");
		// Drawing starts after a learner input, so the oldest drawn exchange shows only its answer:
		// count drawn answers (one per exchange) rather than user bubbles.
		const drawnAnswers = () => (container.textContent ?? "").match(/Exchange \d+ answer/g)?.length ?? 0;
		const initialUserCount = drawnAnswers();
		assert.equal(initialUserCount, 5, "expected only the newest 5 exchanges drawn on open");

		// Stub bounding boxes and scroll geometry on the divider and its scrollable ancestors.
		divider.getBoundingClientRect = () => makeRect(10, 40);
		const ancestors: HTMLElement[] = [];
		for (let el = divider.parentElement; el && el !== container; el = el.parentElement) {
			ancestors.push(el);
			el.getBoundingClientRect = () => makeRect(0, 400);
			Object.defineProperty(el, "scrollHeight", {
				configurable: true,
				get: () => drawnAnswers() * 200,
			});
			el.scrollTop = 100;
		}
		const heightBefore = initialUserCount * 200;

		await act(async () => {
			dispatchDomEvent(divider, "wheel", { deltaY: -80 });
		});

		const afterUserCount = drawnAnswers();
		assert.equal(afterUserCount, 10, "expected wheel-up to draw the 5 earlier exchanges");
		assert.ok(
			container.querySelector('[data-testid="earlier-history-divider"]'),
			"expected EarlierHistoryDivider to remain for the remaining 2 exchanges",
		);
		const addedHeight = afterUserCount * 200 - heightBefore;
		assert.ok(addedHeight > 0);
		assert.ok(
			ancestors.some((el) => el.scrollTop === 100 + addedHeight),
			`expected scroller scrollTop to grow by added height (${addedHeight})`,
		);
	});
});
