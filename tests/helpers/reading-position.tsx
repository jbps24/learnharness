import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Chat } from "../../components/chat.tsx";
import { InteractionLayersProvider } from "../../components/interaction-layers.tsx";
import { ServerEventsProvider, type NotifySource } from "../../components/server-events.tsx";
import type { LhMessage, TurnUsage } from "../../src/core/index.ts";

// Shared harness for the plan 029 part 2 tests (reading position). The DOM
// has no layout, so the scroller and the message rows get a mocked geometry:
// each row is a box in document space, its rect is that box minus scrollTop.

const dom = parseHTML("<!doctype html><html><body></body></html>");
const noopObserver = class {
	observe() {}
	unobserve() {}
	disconnect() {}
	takeRecords() { return []; }
};
const resizeTargets: Array<{ target: Element; cb: ResizeObserverCallback }> = [];
class MockResizeObserver {
	private cb: ResizeObserverCallback;
	constructor(cb: ResizeObserverCallback) { this.cb = cb; }
	observe(target: Element) { resizeTargets.push({ target, cb: this.cb }); }
	unobserve(target: Element) {
		const at = resizeTargets.findIndex((e) => e.target === target && e.cb === this.cb);
		if (at >= 0) resizeTargets.splice(at, 1);
	}
	disconnect() {
		for (let i = resizeTargets.length - 1; i >= 0; i--) if (resizeTargets[i]!.cb === this.cb) resizeTargets.splice(i, 1);
	}
}
const memoryStorage = () => {
	const map = new Map<string, string>();
	return {
		getItem: (k: string) => map.get(k) ?? null,
		setItem: (k: string, v: string) => { map.set(k, v); },
		removeItem: (k: string) => { map.delete(k); },
		clear: () => { map.clear(); },
	};
};
const location = { hash: "", href: "http://localhost/", pathname: "/", search: "" };
Object.assign(dom.window, {
	location,
	matchMedia: () => ({
		matches: false,
		media: "",
		onchange: null,
		addListener() {},
		removeListener() {},
		addEventListener() {},
		removeEventListener() {},
		dispatchEvent() { return false; },
	}),
	requestAnimationFrame: (cb: (t: number) => void) => setTimeout(() => cb(Date.now()), 0),
	cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
	// The transcript scroller reports itself scrollable, as in the app's CSS, so
	// use-stick-to-bottom's wheel handler finds it (learnerScrollTo below).
	getComputedStyle: (el: unknown) => ({ getPropertyValue: () => "", overflowY: "visible", overflow: el === activeLayout?.scroller ? "auto" : "visible" }),
});
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	HTMLElement: dom.HTMLElement,
	Element: dom.Element,
	Node: dom.Node,
	Event: dom.Event,
	CustomEvent: dom.CustomEvent,
	KeyboardEvent: dom.KeyboardEvent,
	ResizeObserver: MockResizeObserver,
	MutationObserver: noopObserver,
	IntersectionObserver: noopObserver,
	matchMedia: (dom.window as unknown as { matchMedia: unknown }).matchMedia,
	requestAnimationFrame: (dom.window as unknown as { requestAnimationFrame: unknown }).requestAnimationFrame,
	cancelAnimationFrame: (dom.window as unknown as { cancelAnimationFrame: unknown }).cancelAnimationFrame,
	getComputedStyle: (dom.window as unknown as { getComputedStyle: unknown }).getComputedStyle,
	sessionStorage: memoryStorage(),
	localStorage: memoryStorage(),
	IS_REACT_ACT_ENVIRONMENT: true,
});
(dom.Element.prototype as unknown as { scrollIntoView?: () => void }).scrollIntoView ??= () => {};
(dom.Element.prototype as unknown as { getAnimations?: () => unknown[] }).getAnimations ??= () => [];
(dom.Element.prototype as unknown as { animate?: () => unknown }).animate ??= () => ({
	finished: Promise.resolve(),
	cancel() {},
	play() {},
	pause() {},
});

export const CLIENT_HEIGHT = 600;

export interface Box { top: number; height: number }

export interface Layout {
	scroller: HTMLElement;
	/** Document-space box of a message row, by message id. */
	place(messageId: string, top: number, height: number): void;
	scrollTop(): number;
	/** scrollTop of a fully scrolled-down scroller. */
	bottom(): number;
	/** Viewport top of the row of this message (document top minus scrollTop). */
	rowTop(messageId: string): number;
	/** The learner moves the scroller: sets scrollTop and emits the scroll event. */
	learnerScrollTo(top: number): void;
	/** Content resize (the ResizeObserver callbacks), then a short real-time wait. */
	grew(ms?: number): Promise<void>;
}

const noRect = { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON() {} };
let activeLayout: { scroller: HTMLElement; boxes: Map<string, Box>; scrollTop: number } | null = null;

function boxOf(el: Element): Box | undefined {
	if (!activeLayout) return undefined;
	const id = el.getAttribute("id");
	if (id?.startsWith("message-")) return activeLayout.boxes.get(id.slice("message-".length));
	if (el.classList.contains("is-assistant")) {
		const anchor = el.querySelector('[id^="message-"]');
		return anchor ? activeLayout.boxes.get(anchor.getAttribute("id")!.slice("message-".length)) : undefined;
	}
	if (el.getAttribute("data-testid") === "user-message") {
		const part = el.getAttribute("data-find-part") ?? "";
		return activeLayout.boxes.get(part.replace(/:you$/, ""));
	}
	return undefined;
}

(dom.Element.prototype as unknown as { getBoundingClientRect: () => DOMRect }).getBoundingClientRect = function (this: Element) {
	const layout = activeLayout;
	if (!layout) return noRect as DOMRect;
	if (this === layout.scroller) return { ...noRect, bottom: CLIENT_HEIGHT, right: 800, width: 800, height: CLIENT_HEIGHT } as DOMRect;
	if (this === layout.scroller.firstElementChild) {
		const scrollHeight = layout.scroller.scrollHeight;
		return { ...noRect, top: -layout.scrollTop, y: -layout.scrollTop, bottom: scrollHeight - layout.scrollTop, right: 800, width: 800, height: scrollHeight } as DOMRect;
	}
	const box = boxOf(this);
	if (!box) return noRect as DOMRect;
	const top = box.top - layout.scrollTop;
	return { ...noRect, top, y: top, bottom: top + box.height, right: 800, width: 800, height: box.height } as DOMRect;
};

function bindLayout(host: HTMLElement, startScrollTop: number): Layout {
	const log = host.querySelector('[role="log"]');
	if (!log) throw new Error("the transcript log is not mounted");
	const scroller = log.firstElementChild as HTMLElement;
	const state = { scroller, boxes: new Map<string, Box>(), scrollTop: startScrollTop };
	activeLayout = state;
	const scrollHeight = () => Math.max(CLIENT_HEIGHT, ...Array.from(state.boxes.values(), (b) => b.top + b.height));
	const max = () => Math.max(0, scroller.scrollHeight - CLIENT_HEIGHT);
	Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: scrollHeight });
	Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => CLIENT_HEIGHT });
	Object.defineProperty(scroller, "scrollTop", {
		configurable: true,
		get: () => state.scrollTop,
		set: (v: number) => { state.scrollTop = Math.max(0, Math.min(v, max())); },
	});
	(scroller as unknown as { scrollTo: (o?: ScrollToOptions | number, y?: number) => void }).scrollTo = (o, y) => {
		const next = typeof o === "number" ? (y ?? 0) : (o?.top ?? state.scrollTop);
		state.scrollTop = Math.max(0, Math.min(next, max()));
	};
	return {
		scroller,
		place: (id, top, height) => { state.boxes.set(id, { top, height }); },
		scrollTop: () => state.scrollTop,
		bottom: max,
		rowTop: (id) => (state.boxes.get(id)?.top ?? 0) - state.scrollTop,
		learnerScrollTo: (top) => {
			const next = Math.max(0, Math.min(top, max()));
			// A learner scrolls with a wheel or trackpad: the wheel event comes
			// before the scroll. use-stick-to-bottom stops following on an upward
			// wheel at once; a bare scroll event is only judged 1 ms later, after
			// a pending follow frame may already have moved the view.
			const wheel = new dom.Event("wheel");
			Object.defineProperty(wheel, "deltaY", { value: next - state.scrollTop });
			scroller.dispatchEvent(wheel);
			state.scrollTop = next;
			scroller.dispatchEvent(new dom.Event("scroll"));
		},
		grew: async (ms = 300) => {
			await act(async () => {
				for (const entry of [...resizeTargets]) {
					entry.cb([{ target: entry.target, contentRect: entry.target.getBoundingClientRect() } as unknown as ResizeObserverEntry], {} as ResizeObserver);
				}
				await new Promise((r) => setTimeout(r, ms));
			});
		},
	};
}

export function setHash(hash: string): void {
	location.hash = hash;
}

export async function flush(ms = 30): Promise<void> {
	await act(async () => {
		await new Promise((r) => setTimeout(r, ms));
	});
}

export function userMessage(id: string, text: string, timestamp = 1): LhMessage {
	return { id, role: "user", content: text, timestamp } as LhMessage;
}

export function assistantText(id: string, text: string, timestamp = 2): LhMessage {
	return {
		id,
		role: "assistant",
		content: [{ type: "text", text }],
		stopReason: "stop",
		timestamp,
		provider: "openrouter",
		model: "test",
	} as LhMessage;
}

/** An assistant message that ends in a pending ask_user_question (the question dock). */
export function assistantAsking(id: string, text: string, timestamp = 2): LhMessage {
	return {
		id,
		role: "assistant",
		content: [
			{ type: "text", text },
			{ type: "toolCall", id: `q_${id}`, name: "ask_user_question", arguments: { question: "What do you think?", options: [{ label: "A" }, { label: "B" }] } },
		],
		stopReason: "toolUse",
		timestamp,
		provider: "openrouter",
		model: "test",
	} as LhMessage;
}

export function turnFor(messageId: string): TurnUsage {
	return { id: `turn_${messageId}`, messageId, at: "2026-11-28T00:00:00.000Z", model: "anthropic:claude-sonnet-4-5", steps: [] };
}

export interface LiveStream {
	response(): Response;
	push(event: unknown): void;
	end(): void;
}

/** The SSE body of an attached turn: events are pushed by the test. */
export function liveStream(): LiveStream {
	const encoder = new TextEncoder();
	let controller!: ReadableStreamDefaultController<Uint8Array>;
	let closed = false;
	const body = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
	return {
		response: () => new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } }),
		push: (event) => { if (!closed) controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)); },
		end: () => {
			if (closed) return;
			closed = true;
			controller.enqueue(encoder.encode("data: [DONE]\n\n"));
			controller.close();
		},
	};
}

export interface ServerState {
	messages: LhMessage[];
	turns: TurnUsage[];
	turnInFlight: boolean;
	stream?: LiveStream;
	/** Optional provider entries for /api/models (e.g. keyPresent: true to allow composer sends). */
	providers?: Array<{ id: string; keyPresent: boolean }>;
	/** Called for the POST to /break; may push the record the server would hold after it. */
	onBreakPost?: (body: { input: { type: string; toolCallId: string } }) => void;
	/** Called for a POST to /api/chats/:chatId; may update server.messages before the GET refetch. */
	onChatPost?: (body: unknown) => void;
}

export interface Lesson {
	layout: Layout;
	server: ServerState;
	/** A server event, as the events channel delivers it. */
	emit(name: string, payload: unknown): void;
	host: HTMLElement;
}

const mounted: Array<{ root: Root; host: HTMLElement; stream?: LiveStream }> = [];
const realFetch = globalThis.fetch;

/** Mounts the lesson view, binds the layout BEFORE any fetch resolves, and returns. */
export function mountLesson(opts: {
	chatId?: string;
	messages: LhMessage[];
	server?: Partial<ServerState>;
	scrollTop?: number;
	initiallyInFlight?: boolean;
	/** Row boxes placed before the first render commits their effects. */
	place?: (layout: Layout) => void;
}): Lesson {
	const chatId = opts.chatId ?? "c1";
	const server: ServerState = { messages: opts.messages, turns: [], turnInFlight: false, ...opts.server };
	const handlers = new Map<string, Array<(data: string) => void>>();
	const source: NotifySource = {
		close() {},
		onOpen() {},
		onEvent(name, cb) { handlers.set(name, [...(handlers.get(name) ?? []), cb]); },
	};
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
		if (url.startsWith("/api/jobs")) return Response.json({ jobs: [], turnInFlight: server.turnInFlight });
		if (url === `/api/chats/${chatId}/stream`) {
			if (!server.stream) return new Response("", { status: 409 });
			return server.stream.response();
		}
		if (url === `/api/chats/${chatId}/break` && init?.method === "POST") {
			server.onBreakPost?.(JSON.parse(String(init.body)));
			return Response.json({ ok: true });
		}
		if (url === `/api/chats/${chatId}?view=stats`) return Response.json({ turns: server.turns });
		if (url === `/api/chats/${chatId}/side-chats`) return Response.json({ threads: [], answering: {} });
		if (url === "/api/chat" && init?.method === "POST") {
			server.onChatPost?.(JSON.parse(String(init.body)));
			return Response.json({ ok: true });
		}
		if (url.startsWith(`/api/chats/${chatId}`)) {
			return Response.json({ turns: server.turns, messages: server.messages, turnInFlight: server.turnInFlight });
		}
		if (url === "/api/settings") return Response.json({ settings: {} });
		if (url === "/api/models") return Response.json({ models: [], providers: server.providers ?? [], slots: {} });
		return Response.json({});
	}) as typeof fetch;

	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mounted.push({ root, host, stream: server.stream });
	const router = { back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch() {} } as never;
	act(() => {
		root.render(
			<AppRouterContext.Provider value={router}>
				<PathnameContext.Provider value={`/chat/${encodeURIComponent(chatId)}`}>
					<ServerEventsProvider connect={() => source}>
						<InteractionLayersProvider>
							<Chat chatId={chatId} title="Lesson" initialMessages={opts.messages} initiallyInFlight={opts.initiallyInFlight} />
						</InteractionLayersProvider>
					</ServerEventsProvider>
				</PathnameContext.Provider>
			</AppRouterContext.Provider>,
		);
	});
	const layout = bindLayout(host, opts.scrollTop ?? 0);
	opts.place?.(layout);
	return {
		layout,
		server,
		host,
		emit: (name, payload) => {
			const raw = JSON.stringify(payload);
			for (const cb of handlers.get(name) ?? []) cb(raw);
		},
	};
}

export async function cleanup(): Promise<void> {
	globalThis.fetch = realFetch;
	activeLayout = null;
	while (mounted.length > 0) {
		const entry = mounted.pop()!;
		try { entry.stream?.end(); } catch { /* already closed */ }
		await act(async () => { entry.root.unmount(); });
		entry.host.remove();
	}
	document.body.innerHTML = "";
	location.hash = "";
}
