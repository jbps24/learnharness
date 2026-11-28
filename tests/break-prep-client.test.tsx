import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Chat } from "../components/chat.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";
import { newBreakTakenMessage, type LhMessage } from "../src/core/native-messages.ts";

const dom = parseHTML("<!doctype html><html><body></body></html>");
const noopObserver = class {
	observe() {}
	unobserve() {}
	disconnect() {}
	takeRecords() { return []; }
};
const memoryStorage = () => {
	const map = new Map<string, string>();
	return {
		getItem: (k: string) => map.get(k) ?? null,
		setItem: (k: string, v: string) => { map.set(k, v); },
		removeItem: (k: string) => { map.delete(k); },
		clear: () => { map.clear(); },
	};
};
Object.assign(dom.window, {
	location: { hash: "", href: "http://localhost/", pathname: "/", search: "" },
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
	getComputedStyle: () => ({ getPropertyValue: () => "" }),
});
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	HTMLElement: dom.HTMLElement,
	Element: dom.Element,
	Node: dom.Node,
	CustomEvent: dom.CustomEvent,
	KeyboardEvent: dom.KeyboardEvent,
	ResizeObserver: noopObserver,
	MutationObserver: noopObserver,
	IntersectionObserver: noopObserver,
	matchMedia: dom.window.matchMedia,
	requestAnimationFrame: dom.window.requestAnimationFrame,
	cancelAnimationFrame: dom.window.cancelAnimationFrame,
	getComputedStyle: dom.window.getComputedStyle,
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

const realFetch = globalThis.fetch;
const roots: Array<{ root: Root; host: HTMLElement }> = [];

function takenBreakMessages(): LhMessage[] {
	const now = 1_700_000_000_000;
	return [
		{
			id: "m_asst",
			role: "assistant",
			api: "anthropic-messages",
			provider: "anthropic",
			model: "claude-sonnet-4-20250514",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "toolUse",
			timestamp: now,
			content: [{ type: "toolCall", id: "tc_break", name: "suggest_break", arguments: { requestedBy: "window" } }],
		},
		{
			id: "m_res",
			role: "toolResult",
			toolCallId: "tc_break",
			toolName: "suggest_break",
			content: [{ type: "text", text: "ok" }],
			details: { ok: true },
			isError: false,
			timestamp: now + 1,
		},
		newBreakTakenMessage("tc_break", 5, now + 2),
	];
}

function createFakeNotifySource() {
	const listeners = new Map<string, Set<(data: string) => void>>();
	const source: NotifySource = {
		close() {},
		onOpen() {},
		onEvent(name, cb) {
			const set = listeners.get(name) ?? new Set();
			listeners.set(name, set);
			set.add(cb);
		},
	};
	const emit = (name: string, payload: unknown) => {
		const raw = JSON.stringify(payload);
		for (const cb of listeners.get(name) ?? []) cb(raw);
	};
	return { source, emit };
}

async function flush(ms = 30) {
	await act(async () => {
		await new Promise((r) => setTimeout(r, ms));
	});
}

function mountChat(opts: { chatId: string; getBreakPrep: () => "preparing" | "ready" | "failed" | undefined }) {
	let jobsFetchCount = 0;
	const { source, emit } = createFakeNotifySource();
	const messages = takenBreakMessages();

	globalThis.fetch = (async (input: RequestInfo | URL) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
		if (url.startsWith(`/api/jobs?chatId=${encodeURIComponent(opts.chatId)}`)) {
			jobsFetchCount++;
			const breakPrep = opts.getBreakPrep();
			return Response.json({ jobs: [], turnInFlight: false, ...(breakPrep ? { breakPrep } : {}) });
		}
		if (url.startsWith(`/api/chats/${encodeURIComponent(opts.chatId)}`)) {
			return Response.json({ turns: [], messages });
		}
		if (url === "/api/settings") return Response.json({ settings: {} });
		if (url === "/api/models") return Response.json({ models: [], providers: [], slots: {} });
		return Response.json({});
	}) as typeof globalThis.fetch;

	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.push({ root, host });
	const router = { back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch() {} } as never;

	act(() => {
		root.render(
			<AppRouterContext.Provider value={router}>
				<ServerEventsProvider connect={() => source}>
					<InteractionLayersProvider>
						<Chat chatId={opts.chatId} title="Break prep test" initialMessages={messages} />
					</InteractionLayersProvider>
				</ServerEventsProvider>
			</AppRouterContext.Provider>,
		);
	});

	return {
		emit,
		jobsFetchCount: () => jobsFetchCount,
	};
}

afterEach(() => {
	globalThis.fetch = realFetch;
	while (roots.length > 0) {
		const entry = roots.pop()!;
		act(() => entry.root.unmount());
		entry.host.remove();
	}
	document.body.innerHTML = "";
});

describe("Chat breakPrep client integration", () => {
	// plan 028 part 2: Chat reads breakPrep from /api/jobs?chatId= and passes it as prep to BreakScreen
	it("passes breakPrep from the jobs response to BreakScreen", async () => {
		mountChat({ chatId: "chat_break_prep", getBreakPrep: () => "preparing" });
		await flush();

		const prep = document.body.querySelector('[data-testid="break-prep"]');
		assert.ok(prep, "expected BreakScreen to render data-testid='break-prep'");
		assert.equal(prep.getAttribute("data-state"), "preparing");
		assert.ok(prep.textContent?.includes("Preparing the next part of the lesson…"));
	});

	// plan 028 part 2: Chat refetches /api/jobs through the debounced fetch path on turn-settled while a break is taken
	it("refetches /api/jobs on turn-settled and updates BreakScreen", async () => {
		let currentPrep: "preparing" | "ready" = "preparing";
		const mounted = mountChat({ chatId: "chat_break_prep", getBreakPrep: () => currentPrep });
		await flush();

		const before = mounted.jobsFetchCount();
		assert.ok(before >= 1);

		currentPrep = "ready";
		act(() => mounted.emit("turn-settled", { chatId: "chat_break_prep" }));
		await flush(320);

		assert.ok(mounted.jobsFetchCount() > before, "expected /api/jobs refetch after turn-settled");
		const prep = document.body.querySelector('[data-testid="break-prep"]');
		assert.equal(prep?.getAttribute("data-state"), "ready");
		assert.ok(prep?.textContent?.includes("Ready. You can close the lid."));
	});

	// plan 028 part 2: Chat refetches /api/jobs through the debounced fetch path on compaction-changed while a break is taken
	it("refetches /api/jobs on compaction-changed and updates BreakScreen", async () => {
		let currentPrep: "preparing" | "ready" = "preparing";
		const mounted = mountChat({ chatId: "chat_break_prep", getBreakPrep: () => currentPrep });
		await flush();

		const before = mounted.jobsFetchCount();
		currentPrep = "ready";
		act(() => mounted.emit("compaction-changed", { chatId: "chat_break_prep", running: false }));
		await flush(320);

		assert.ok(mounted.jobsFetchCount() > before, "expected /api/jobs refetch after compaction-changed");
		const prep = document.body.querySelector('[data-testid="break-prep"]');
		assert.equal(prep?.getAttribute("data-state"), "ready");
	});

	// plan 028 part 2: Chat refetches /api/jobs on turn-started and record-changed for this chat, ignoring other chats
	it("refetches /api/jobs on turn-started and record-changed for this chat and ignores other chats", async () => {
		const mounted = mountChat({ chatId: "chat_break_prep", getBreakPrep: () => "preparing" });
		await flush();

		const afterMount = mounted.jobsFetchCount();
		act(() => mounted.emit("turn-settled", { chatId: "other_chat" }));
		await flush(320);
		assert.equal(mounted.jobsFetchCount(), afterMount, "events for other chats should not refetch /api/jobs");

		act(() => mounted.emit("turn-started", { chatId: "chat_break_prep" }));
		await flush(320);
		const afterTurnStart = mounted.jobsFetchCount();
		assert.ok(afterTurnStart > afterMount, "expected /api/jobs refetch after turn-started");

		act(() => mounted.emit("record-changed", { chatId: "chat_break_prep" }));
		await flush(320);
		assert.ok(mounted.jobsFetchCount() > afterTurnStart, "expected /api/jobs refetch after record-changed");
	});

	// plan 028 part 2: Chat refetches /api/jobs on jobs-changed for this chat while a break is taken
	it("refetches /api/jobs on jobs-changed for this chat", async () => {
		const mounted = mountChat({ chatId: "chat_break_prep", getBreakPrep: () => "preparing" });
		await flush();

		const before = mounted.jobsFetchCount();
		act(() => mounted.emit("jobs-changed", { chatId: "chat_break_prep" }));
		await flush(320);

		assert.ok(mounted.jobsFetchCount() > before, "expected /api/jobs refetch after jobs-changed");
	});
});

describe("Chat breakPrep transition lifecycle", () => {
	function breakOfferMessages(toolCallId: string, now: number): LhMessage[] {
		return [
			{
				id: `m_user_${toolCallId}`,
				role: "user",
				content: "Let's keep going.",
				timestamp: now - 10,
			},
			{
				id: `m_asst_${toolCallId}`,
				role: "assistant",
				api: "anthropic-messages",
				provider: "anthropic",
				model: "claude-sonnet-4-20250514",
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "toolUse",
				timestamp: now,
				content: [{ type: "toolCall", id: toolCallId, name: "suggest_break", arguments: { requestedBy: "window" } }],
			},
			{
				id: `m_res_${toolCallId}`,
				role: "toolResult",
				toolCallId,
				toolName: "suggest_break",
				content: [{ type: "text", text: "ok" }],
				details: { ok: true },
				isError: false,
				timestamp: now + 1,
			},
			{
				id: `m_text_${toolCallId}`,
				role: "assistant",
				api: "anthropic-messages",
				provider: "anthropic",
				model: "claude-sonnet-4-20250514",
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "stop",
				timestamp: now + 2,
				content: [{ type: "text", text: "Let's take a short break." }],
			},
		];
	}

	function breakEndedMessage(toolCallId: string, breakMs: number, now: number): LhMessage {
		return {
			id: `m_end_${toolCallId}`,
			role: "custom",
			customType: "break-ended",
			content: "",
			display: true,
			details: { toolCallId, breakMs },
			timestamp: now,
		};
	}

	function mountInteractiveChat(opts: {
		chatId: string;
		initialMessages: LhMessage[];
		onJobsFetch: () => Promise<"preparing" | "ready" | "failed" | undefined> | ("preparing" | "ready" | "failed" | undefined);
	}) {
		let jobsFetchCount = 0;
		const serverMessages = [...opts.initialMessages];
		const { source, emit } = createFakeNotifySource();

		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
			if (url.startsWith(`/api/jobs?chatId=${encodeURIComponent(opts.chatId)}`)) {
				jobsFetchCount++;
				const breakPrep = await opts.onJobsFetch();
				return Response.json({ jobs: [], turnInFlight: false, ...(breakPrep ? { breakPrep } : {}) });
			}
			if (url === `/api/chats/${encodeURIComponent(opts.chatId)}/break` && init?.method === "POST") {
				const body = JSON.parse(String(init.body)) as { input: { type: "take" | "skip" | "continue"; toolCallId: string } };
				if (body.input.type === "take") {
					serverMessages.push(newBreakTakenMessage(body.input.toolCallId, 5, Date.now()));
				} else if (body.input.type === "continue") {
					serverMessages.push(breakEndedMessage(body.input.toolCallId, 300_000, Date.now()));
				}
				return Response.json({ ok: true });
			}
			if (url === `/api/chats/${encodeURIComponent(opts.chatId)}?view=stats`) {
				return Response.json({ turns: [] });
			}
			if (url === `/api/chats/${encodeURIComponent(opts.chatId)}/side-chats`) {
				return Response.json({ threads: [], answering: {} });
			}
			if (url.startsWith(`/api/chats/${encodeURIComponent(opts.chatId)}`)) {
				return Response.json({ turns: [], messages: [...serverMessages] });
			}
			if (url === "/api/settings") return Response.json({ settings: {} });
			if (url === "/api/models") return Response.json({ models: [], providers: [], slots: {} });
			return Response.json({});
		}) as typeof globalThis.fetch;

		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		roots.push({ root, host });
		const router = { back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch() {} } as never;

		act(() => {
			root.render(
				<AppRouterContext.Provider value={router}>
					<ServerEventsProvider connect={() => source}>
						<InteractionLayersProvider>
							<Chat chatId={opts.chatId} title="Break prep transition test" initialMessages={opts.initialMessages} />
						</InteractionLayersProvider>
					</ServerEventsProvider>
				</AppRouterContext.Provider>,
			);
		});

		return {
			emit,
			serverMessages,
			jobsFetchCount: () => jobsFetchCount,
		};
	}

	it("fetches /api/jobs and shows the fetched status when the newest break transitions to taken", async () => {
		const now = Date.now();
		let currentPrep: "preparing" | "ready" | "failed" | undefined = undefined;
		const mounted = mountInteractiveChat({
			chatId: "chat_break_take",
			initialMessages: breakOfferMessages("tc_take_1", now),
			onJobsFetch: () => currentPrep,
		});
		await flush();

		const afterMount = mounted.jobsFetchCount();
		const takeButton = document.body.querySelector('[data-testid="break-dock"] button');
		assert.ok(takeButton, "expected BreakDock Take button");
		assert.equal(document.body.querySelector('[data-testid="break-screen"]'), null);

		currentPrep = "preparing";
		act(() => {
			(takeButton as HTMLElement).click();
		});
		await flush();

		assert.ok(mounted.jobsFetchCount() > afterMount, "expected transition to taken to fetch /api/jobs");
		const prep = document.body.querySelector('[data-testid="break-prep"]');
		assert.ok(prep, "expected BreakScreen to show fetched breakPrep status");
		assert.equal(prep.getAttribute("data-state"), "preparing");
		assert.ok(prep.textContent?.includes("Preparing the next part of the lesson…"));
	});

	it("clears the previous break status before the new fetch returns when a second break is taken", async () => {
		const now = Date.now();
		let nextJobsFetch: (() => Promise<"preparing" | "ready" | "failed" | undefined>) | null = null;
		let currentPrep: "preparing" | "ready" | "failed" | undefined = "ready";
		const firstMessages = [
			...breakOfferMessages("tc_first", now - 60_000),
			newBreakTakenMessage("tc_first", 5, now - 30_000),
		];
		const mounted = mountInteractiveChat({
			chatId: "chat_break_second",
			initialMessages: firstMessages,
			onJobsFetch: () => (nextJobsFetch ? nextJobsFetch() : currentPrep),
		});
		await flush();

		const firstPrep = document.body.querySelector('[data-testid="break-prep"]');
		assert.equal(firstPrep?.getAttribute("data-state"), "ready");
		assert.ok(firstPrep?.textContent?.includes("Ready. You can close the lid."));

		const continueButton = document.body.querySelector('[data-testid="break-screen"] button');
		assert.ok(continueButton, "expected BreakScreen Continue button");
		act(() => {
			(continueButton as HTMLElement).click();
		});
		await flush();

		assert.equal(document.body.querySelector('[data-testid="break-screen"]'), null);

		mounted.serverMessages.push(...breakOfferMessages("tc_second", Date.now()));
		act(() => mounted.emit("record-changed", { chatId: "chat_break_second" }));
		await flush();

		const takeSecondButton = document.body.querySelector('[data-testid="break-dock"] button');
		assert.ok(takeSecondButton, "expected BreakDock Take button for second break");

		let resolveSecondJobs: ((value: "preparing" | "ready" | "failed" | undefined) => void) | undefined;
		nextJobsFetch = () =>
			new Promise<"preparing" | "ready" | "failed" | undefined>((resolve) => {
				resolveSecondJobs = resolve;
			});

		const beforeSecondTake = mounted.jobsFetchCount();
		act(() => {
			(takeSecondButton as HTMLElement).click();
		});
		await flush();

		assert.ok(document.body.querySelector('[data-testid="break-screen"]'), "expected BreakScreen for second break");
		assert.ok(mounted.jobsFetchCount() > beforeSecondTake, "expected new /api/jobs fetch when second break is taken");
		assert.equal(
			document.body.querySelector('[data-testid="break-prep"]'),
			null,
			"expected old breakPrep status not to be shown before the new fetch returns",
		);

		assert.ok(resolveSecondJobs, "expected pending /api/jobs request");
		nextJobsFetch = null;
		currentPrep = "preparing";
		resolveSecondJobs("preparing");
		await flush();

		const secondPrep = document.body.querySelector('[data-testid="break-prep"]');
		assert.equal(secondPrep?.getAttribute("data-state"), "preparing");
		assert.ok(secondPrep?.textContent?.includes("Preparing the next part of the lesson…"));
	});
});
