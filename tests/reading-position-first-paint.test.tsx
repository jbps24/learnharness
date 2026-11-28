import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Chat } from "../components/chat.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";
import type { LhMessage, TurnUsage } from "../src/core/index.ts";
import {
	assistantText,
	CLIENT_HEIGHT,
	flush,
	liveStream,
	setHash,
	turnFor,
	userMessage,
	type Box,
	type LiveStream,
} from "./helpers/reading-position.tsx";

const near = (actual: number, expected: number, slack = 5) => Math.abs(actual - expected) <= slack;

const history = (): LhMessage[] => [
	userMessage("u1", "First question", 1),
	assistantText("a1", "First answer", 2),
	userMessage("u2", "Second question", 3),
	assistantText("a2", "Second answer", 4),
];

const historyBoxes = (): Map<string, Box> =>
	new Map([
		["u1", { top: 0, height: 200 }],
		["a1", { top: 200, height: 800 }],
		["u2", { top: 1000, height: 100 }],
		["a2", { top: 1100, height: 1500 }],
	]);

const noRect = { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON() {} };

function boxOf(el: Element, boxes: Map<string, Box>): Box | undefined {
	const id = el.getAttribute("id");
	if (id?.startsWith("message-")) return boxes.get(id.slice("message-".length));
	if (el.classList.contains("is-assistant")) {
		const anchor = el.querySelector('[id^="message-"]');
		return anchor ? boxes.get(anchor.getAttribute("id")!.slice("message-".length)) : undefined;
	}
	if (el.getAttribute("data-testid") === "user-message") {
		const part = el.getAttribute("data-find-part") ?? "";
		return boxes.get(part.replace(/:you$/, ""));
	}
	return undefined;
}

const isScroller = (el: Element): boolean => el.parentElement?.getAttribute("role") === "log";
const isScrollerContent = (el: Element): boolean => el.parentElement?.parentElement?.getAttribute("role") === "log";

interface FirstPaintLesson {
	scrollTop(): number;
	bottom(): number;
	rowTop(messageId: string): number;
	scrollWrites: number[];
	learnerScrollTo(top: number): void;
	resolveStats(turns: TurnUsage[]): void;
	host: HTMLElement;
}

const cleanups: Array<() => Promise<void>> = [];

function mountFirstPaint(opts: {
	messages: LhMessage[];
	boxes: Map<string, Box>;
	initialAnswerStartId?: string;
	initiallyInFlight?: boolean;
	turnInFlight?: boolean;
	stream?: LiveStream;
}): FirstPaintLesson {
	const chatId = "c1";
	const state = { scrollTop: 0, scrollWrites: [] as number[] };
	const scrollHeight = () => Math.max(CLIENT_HEIGHT, ...Array.from(opts.boxes.values(), (b) => b.top + b.height));
	const bottom = () => Math.max(0, scrollHeight() - CLIENT_HEIGHT);

	const realFetch = globalThis.fetch;
	const realGetBCR = Element.prototype.getBoundingClientRect;
	const realResizeObserver = globalThis.ResizeObserver;
	globalThis.ResizeObserver = class {
		private cb: ResizeObserverCallback;
		private timers = new Map<Element, ReturnType<typeof setTimeout>>();
		constructor(cb: ResizeObserverCallback) { this.cb = cb; }
		observe(target: Element) {
			const prev = this.timers.get(target);
			if (prev !== undefined) clearTimeout(prev);
			const timer = setTimeout(() => {
				this.timers.delete(target);
				this.cb([{ target, contentRect: target.getBoundingClientRect() } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver);
			}, 0);
			this.timers.set(target, timer);
		}
		unobserve(target: Element) {
			const timer = this.timers.get(target);
			if (timer !== undefined) {
				clearTimeout(timer);
				this.timers.delete(target);
			}
		}
		disconnect() {
			for (const timer of this.timers.values()) clearTimeout(timer);
			this.timers.clear();
		}
	} as unknown as typeof ResizeObserver;
	const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
	const savedDescriptors = new Map<string, PropertyDescriptor | undefined>();
	for (const key of ["scrollHeight", "clientHeight", "scrollTop", "scrollTo"]) {
		savedDescriptors.set(key, Object.getOwnPropertyDescriptor(proto, key));
	}

	Element.prototype.getBoundingClientRect = function (this: Element) {
		const h = scrollHeight();
		if (isScroller(this)) return { ...noRect, bottom: CLIENT_HEIGHT, right: 800, width: 800, height: CLIENT_HEIGHT } as DOMRect;
		if (isScrollerContent(this)) {
			return { ...noRect, top: -state.scrollTop, y: -state.scrollTop, bottom: h - state.scrollTop, right: 800, width: 800, height: h } as DOMRect;
		}
		const box = boxOf(this, opts.boxes);
		if (!box) return noRect as DOMRect;
		const top = box.top - state.scrollTop;
		return { ...noRect, top, y: top, bottom: top + box.height, right: 800, width: 800, height: box.height } as DOMRect;
	};

	Object.defineProperty(proto, "scrollHeight", {
		configurable: true,
		get(this: Element) { return isScroller(this) ? scrollHeight() : 0; },
	});
	Object.defineProperty(proto, "clientHeight", {
		configurable: true,
		get(this: Element) { return isScroller(this) ? CLIENT_HEIGHT : 0; },
	});
	Object.defineProperty(proto, "scrollTop", {
		configurable: true,
		get(this: Element) { return isScroller(this) ? state.scrollTop : 0; },
		set(this: Element, v: number) {
			if (!isScroller(this)) return;
			const next = Math.max(0, Math.min(v, bottom()));
			state.scrollTop = next;
			state.scrollWrites.push(next);
		},
	});
	Object.defineProperty(proto, "scrollTo", {
		configurable: true,
		writable: true,
		value(this: Element, o?: ScrollToOptions | number, y?: number) {
			if (!isScroller(this)) return;
			const raw = typeof o === "number" ? (y ?? 0) : (o?.top ?? state.scrollTop);
			const next = Math.max(0, Math.min(raw, bottom()));
			state.scrollTop = next;
			state.scrollWrites.push(next);
		},
	});

	let resolveStats!: (turns: TurnUsage[]) => void;
	const statsPending = new Promise<TurnUsage[]>((resolve) => {
		resolveStats = resolve;
	});

	const source: NotifySource = { close() {}, onOpen() {}, onEvent() {} };
	globalThis.fetch = (async (input: RequestInfo | URL) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
		if (url.startsWith("/api/jobs")) return Response.json({ jobs: [], turnInFlight: opts.turnInFlight ?? false });
		if (url === `/api/chats/${chatId}/stream`) {
			if (!opts.stream) return new Response("", { status: 409 });
			return opts.stream.response();
		}
		if (url === `/api/chats/${chatId}?view=stats`) {
			const turns = await statsPending;
			return Response.json({ turns });
		}
		if (url === `/api/chats/${chatId}/side-chats`) return Response.json({ threads: [], answering: {} });
		if (url.startsWith(`/api/chats/${chatId}`)) return Response.json({ turns: [], messages: opts.messages, turnInFlight: opts.turnInFlight ?? false });
		if (url === "/api/settings") return Response.json({ settings: {} });
		if (url === "/api/models") return Response.json({ models: [], providers: [], slots: {} });
		return Response.json({});
	}) as typeof fetch;

	const host = document.createElement("div");
	document.body.appendChild(host);
	const root: Root = createRoot(host);
	const router = { back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch() {} } as never;

	cleanups.push(async () => {
		globalThis.fetch = realFetch;
		Element.prototype.getBoundingClientRect = realGetBCR;
		globalThis.ResizeObserver = realResizeObserver;
		for (const [key, desc] of savedDescriptors) {
			if (desc) Object.defineProperty(proto, key, desc);
			else delete proto[key];
		}
		try { opts.stream?.end(); } catch { /* already closed */ }
		await act(async () => { root.unmount(); });
		host.remove();
		document.body.innerHTML = "";
		setHash("");
	});

	act(() => {
		root.render(
			<AppRouterContext.Provider value={router}>
				<ServerEventsProvider connect={() => source}>
					<InteractionLayersProvider>
						<Chat
							chatId={chatId}
							title="Lesson"
							initialMessages={opts.messages}
							initiallyInFlight={opts.initiallyInFlight}
							initialAnswerStartId={opts.initialAnswerStartId}
						/>
					</InteractionLayersProvider>
				</ServerEventsProvider>
			</AppRouterContext.Provider>,
		);
	});

	return {
		scrollTop: () => state.scrollTop,
		bottom,
		rowTop: (id) => (opts.boxes.get(id)?.top ?? 0) - state.scrollTop,
		scrollWrites: state.scrollWrites,
		learnerScrollTo: (top) => {
			const scroller = host.querySelector('[role="log"]')?.firstElementChild as HTMLElement | null;
			state.scrollTop = Math.max(0, Math.min(top, bottom()));
			scroller?.dispatchEvent(new Event("scroll"));
		},
		resolveStats,
		host,
	};
}

describe("reading position first paint (plan 030 part 1)", () => {
	afterEach(async () => {
		while (cleanups.length > 0) await cleanups.pop()!();
	});

	// plan 030 part 1: with initialAnswerStartId set the view lands on that row at mount without any stats fetch answered, and the scroller is never set to the bottom first
	it("lands on initialAnswerStartId at mount without stats and never scrolls to the bottom first", async () => {
		const lesson = mountFirstPaint({
			messages: history(),
			boxes: historyBoxes(),
			initialAnswerStartId: "a2",
		});
		await flush(50);

		assert.ok(near(lesson.scrollTop(), 1100 - 16), `scrollTop ${lesson.scrollTop()} should put a2 16 px below the top`);
		assert.ok(near(lesson.rowTop("a2"), 16));
		assert.ok(!lesson.scrollWrites.some((top) => near(top, lesson.bottom())), `scroller should never have been set to bottom ${lesson.bottom()} (writes: ${lesson.scrollWrites.join(", ")})`);
	});

	// plan 030 part 1: the landing on open counts as done (openLanded); the later turns fetch does not land again
	it("does not land again when the later turns fetch resolves", async () => {
		const lesson = mountFirstPaint({
			messages: history(),
			boxes: historyBoxes(),
			initialAnswerStartId: "a2",
		});
		await flush(50);

		lesson.learnerScrollTo(300);
		lesson.resolveStats([turnFor("a1"), turnFor("a2")]);
		await flush(50);

		assert.ok(near(lesson.scrollTop(), 300), `scrollTop ${lesson.scrollTop()} should stay at 300 after turns arrive`);
	});

	// plan 030 part 1: a session-navigation hash target wins over initialAnswerStartId
	it("lets a hash arrival target win over initialAnswerStartId", async () => {
		setHash("#message-a1");
		const lesson = mountFirstPaint({
			messages: history(),
			boxes: historyBoxes(),
			initialAnswerStartId: "a2",
		});
		await flush(200);

		assert.ok(near(lesson.scrollTop(), 200 - 16), `scrollTop ${lesson.scrollTop()} should rest on the hash target a1`);
	});

	// plan 030 part 1: a running turn at mount -> no landing
	it("does not land on initialAnswerStartId when a turn is running at mount", async () => {
		const messages = [userMessage("u1", "First question", 1), assistantText("a1", "First answer", 2), userMessage("u2", "Second question", 3)];
		const boxes = new Map<string, Box>([
			["u1", { top: 0, height: 200 }],
			["a1", { top: 200, height: 800 }],
			["u2", { top: 1000, height: 100 }],
		]);
		const stream = liveStream();
		const lesson = mountFirstPaint({
			messages,
			boxes,
			initialAnswerStartId: "a1",
			initiallyInFlight: true,
			turnInFlight: true,
			stream,
		});
		await flush(50);

		assert.ok(!near(lesson.scrollTop(), 200 - 16), `scrollTop ${lesson.scrollTop()} should not land on a1 while a turn is running`);
	});

	// plan 030 part 1: no prop -> the plan 029 path still lands after the turns fetch
	it("falls back to the plan 029 path after turns arrive when initialAnswerStartId is omitted", async () => {
		const lesson = mountFirstPaint({
			messages: history(),
			boxes: historyBoxes(),
		});
		await flush(50);

		assert.ok(near(lesson.scrollTop(), lesson.bottom()), `scrollTop ${lesson.scrollTop()} should start at bottom ${lesson.bottom()} before turns arrive`);

		lesson.resolveStats([turnFor("a1"), turnFor("a2")]);
		await flush(50);

		assert.ok(near(lesson.scrollTop(), 1100 - 16), `scrollTop ${lesson.scrollTop()} should land on a2 after turns arrive`);
	});

	// plan 030 part 1: initialAnswerStartId whose row is not drawn -> today's path (bottom, then the plan 029 landing once the turns arrive)
	it("falls back to the plan 029 path when the initialAnswerStartId row is not drawn", async () => {
		const lesson = mountFirstPaint({
			messages: history(),
			boxes: historyBoxes(),
			initialAnswerStartId: "missing",
		});
		await flush(50);

		assert.ok(near(lesson.scrollTop(), lesson.bottom()), `scrollTop ${lesson.scrollTop()} should start at bottom ${lesson.bottom()}`);

		lesson.resolveStats([turnFor("a1"), turnFor("a2")]);
		await flush(50);

		assert.ok(near(lesson.scrollTop(), 1100 - 16), `scrollTop ${lesson.scrollTop()} should land on a2 after turns arrive`);
	});
});
