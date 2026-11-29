import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { createRoot } from "react-dom/client";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";
import { SessionCourseFiles } from "../components/session-course-files.tsx";
import type { CourseMaterial } from "../src/core/contracts/course.ts";

interface CourseResponse {
	material: CourseMaterial | null;
	nodes: Array<{ id: string; title: string }>;
}

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
	await cleanup?.();
	cleanup = undefined;
});

function createStorage(): Storage {
	const map = new Map<string, string>();
	return {
		get length() { return map.size; },
		clear() { map.clear(); },
		getItem(key: string) { return map.get(key) ?? null; },
		key(index: number) { return [...map.keys()][index] ?? null; },
		removeItem(key: string) { map.delete(key); },
		setItem(key: string, value: string) { map.set(key, value); },
	};
}

async function flush() {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

function requestUrl(input: string | URL | Request): string {
	return typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
}

async function mountHarness(options: {
	chatId?: string;
	active?: boolean;
	fetchImpl: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
}) {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const win = dom.window;
	const doc = dom.document;
	const storage = createStorage();
	const navigatorStub = { userAgent: "node-test" };

	const listeners = new Map<string, Array<(data: string) => void>>();
	const source: NotifySource = {
		close() {},
		onOpen() {},
		onEvent(name, cb) {
			const list = listeners.get(name) ?? [];
			list.push(cb);
			listeners.set(name, list);
		},
	};

	Object.defineProperty(win, "localStorage", { configurable: true, writable: true, value: storage });
	Object.defineProperty(win, "navigator", { configurable: true, writable: true, value: navigatorStub });

	const prototype = win.HTMLElement.prototype;
	const legacyInputDescriptors = new Map(["attachEvent", "detachEvent"].map((key) => [key, Object.getOwnPropertyDescriptor(prototype, key)]));
	Object.assign(prototype, { attachEvent() {}, detachEvent() {} });
	const textareaPrototype = win.HTMLTextAreaElement.prototype;
	const defaultValueDescriptor = Object.getOwnPropertyDescriptor(textareaPrototype, "defaultValue");
	Object.defineProperty(textareaPrototype, "defaultValue", {
		configurable: true,
		get() { return this.textContent; },
		set(v: string) { this.textContent = v == null ? "" : String(v); },
	});

	const globals: Record<string, unknown> = {
		React,
		window: win,
		self: win,
		document: doc,
		HTMLElement: win.HTMLElement,
		Element: win.Element,
		Node: win.Node,
		HTMLInputElement: win.HTMLInputElement,
		HTMLTextAreaElement: win.HTMLTextAreaElement,
		Event: win.Event,
		MouseEvent: win.MouseEvent,
		CustomEvent: win.CustomEvent,
		localStorage: storage,
		navigator: navigatorStub,
		fetch: options.fetchImpl,
		IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries(globals)) {
		saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}

	const container = doc.getElementById("root")!;
	const root = createRoot(container);
	const initialChatId = options.chatId ?? "chat-1";
	const initialActive = options.active ?? true;

	const renderTree = async (chatId: string, active: boolean) => {
		await act(async () => {
			root.render(
				<InteractionLayersProvider>
					<ServerEventsProvider connect={() => source}>
						<SessionCourseFiles chatId={chatId} active={active} />
					</ServerEventsProvider>
				</InteractionLayersProvider>,
			);
		});
		await flush();
	};

	await renderTree(initialChatId, initialActive);

	cleanup = async () => {
		await act(async () => {
			root.unmount();
		});
		if (defaultValueDescriptor) Object.defineProperty(textareaPrototype, "defaultValue", defaultValueDescriptor);
		else Reflect.deleteProperty(textareaPrototype, "defaultValue");
		for (const [key, descriptor] of legacyInputDescriptors) {
			if (descriptor) Object.defineProperty(prototype, key, descriptor);
			else Reflect.deleteProperty(prototype, key);
		}
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};

	return {
		win,
		doc,
		container,
		rerender: (nextChatId: string, nextActive = true) => renderTree(nextChatId, nextActive),
		emitEvent(name: string, payload: unknown) {
			const raw = JSON.stringify(payload);
			for (const cb of listeners.get(name) ?? []) cb(raw);
		},
	};
}

async function focusElement(win: ReturnType<typeof parseHTML>["window"], el: HTMLElement) {
	await act(async () => {
		el.dispatchEvent(new win.Event("focusin", { bubbles: true }));
	});
}

async function setTextareaValue(win: ReturnType<typeof parseHTML>["window"], textarea: HTMLTextAreaElement, value: string) {
	await act(async () => {
		textarea.dispatchEvent(new win.Event("focusin", { bubbles: true }));
		const setter = Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value")?.set;
		if (setter) setter.call(textarea, value);
		else textarea.value = value;
		textarea.dispatchEvent(new win.Event("input", { bubbles: true }));
		textarea.dispatchEvent(new win.Event("keyup", { bubbles: true }));
	});
}

async function blurElement(win: ReturnType<typeof parseHTML>["window"], el: HTMLElement) {
	await act(async () => {
		el.dispatchEvent(new win.Event("focusout", { bubbles: true }));
	});
	await flush();
}

describe("Exam focus save guards", () => {
	it("focus and blur without a change sends no PATCH and shows no Saved; changed text still saves and shows Saved", async () => {
		const patches: Array<{ url: string; body: unknown }> = [];
		const h = await mountHarness({
			chatId: "chat-unchanged",
			fetchImpl: async (input, init) => {
				const url = requestUrl(input);
				if (init?.method === "PATCH") {
					patches.push({ url, body: JSON.parse(String(init.body)) });
					return jsonResponse({ ok: true });
				}
				return jsonResponse({
					material: { files: [], methods: [], conflicts: [], examFocus: "Initial focus" },
					nodes: [],
				} satisfies CourseResponse);
			},
		});
		const textarea = h.doc.querySelector<HTMLTextAreaElement>("textarea")!;
		assert.equal(textarea.value, "Initial focus");

		await focusElement(h.win, textarea);
		await blurElement(h.win, textarea);
		assert.equal(patches.length, 0);
		assert.equal(h.container.textContent?.includes("Saved"), false);

		await setTextareaValue(h.win, textarea, "  Initial focus  ");
		await blurElement(h.win, textarea);
		assert.equal(patches.length, 0);
		assert.equal(h.container.textContent?.includes("Saved"), false);

		await setTextareaValue(h.win, textarea, "Updated focus");
		await blurElement(h.win, textarea);
		assert.deepEqual(patches, [
			{ url: "/api/chats/chat-unchanged/course", body: { examFocus: "Updated focus" } },
		]);
		assert.equal(h.container.textContent?.includes("Saved"), true);

		await focusElement(h.win, textarea);
		await blurElement(h.win, textarea);
		assert.equal(patches.length, 1);
		assert.equal(h.container.textContent?.includes("Saved"), false);
	});

	it("blurring empty or whitespace-only text when none is saved sends no PATCH and shows no Saved", async () => {
		const patches: Array<{ url: string; body: unknown }> = [];
		const h = await mountHarness({
			chatId: "chat-empty",
			fetchImpl: async (input, init) => {
				const url = requestUrl(input);
				if (init?.method === "PATCH") {
					patches.push({ url, body: JSON.parse(String(init.body)) });
					return jsonResponse({ ok: true });
				}
				return jsonResponse({ material: null, nodes: [] } satisfies CourseResponse);
			},
		});
		const textarea = h.doc.querySelector<HTMLTextAreaElement>("textarea")!;

		await focusElement(h.win, textarea);
		await blurElement(h.win, textarea);
		assert.equal(patches.length, 0);
		assert.equal(h.container.textContent?.includes("Saved"), false);

		await setTextareaValue(h.win, textarea, "   \n  ");
		await blurElement(h.win, textarea);
		assert.equal(patches.length, 0);
		assert.equal(h.container.textContent?.includes("Saved"), false);
	});

	it("ignores stale saveFocus PATCH resolution after switching chatId so the new chat loads cleanly without Saved or error", async () => {
		const chatAPatch = deferred<Response>();
		const chatBGet = deferred<Response>();
		const h = await mountHarness({
			chatId: "chat-a",
			fetchImpl: async (input, init) => {
				const url = requestUrl(input);
				if (url === "/api/chats/chat-a/course" && init?.method === "PATCH") {
					return chatAPatch.promise;
				}
				if (url === "/api/chats/chat-a/course") {
					return jsonResponse({
						material: { files: [], methods: [], conflicts: [], examFocus: "Focus A" },
						nodes: [],
					} satisfies CourseResponse);
				}
				if (url === "/api/chats/chat-b/course") {
					return chatBGet.promise;
				}
				throw new Error(`Unexpected fetch: ${url}`);
			},
		});
		const textarea = h.doc.querySelector<HTMLTextAreaElement>("textarea")!;
		assert.equal(textarea.value, "Focus A");

		await setTextareaValue(h.win, textarea, "Edited A");
		await blurElement(h.win, textarea);

		await h.rerender("chat-b");

		chatAPatch.resolve(jsonResponse({ ok: true }));
		await flush();
		assert.equal(h.container.textContent?.includes("Saved"), false);

		chatBGet.resolve(jsonResponse({
			material: { files: [], methods: [], conflicts: [], examFocus: "Focus B" },
			nodes: [],
		} satisfies CourseResponse));
		await flush();

		assert.equal(h.doc.querySelector<HTMLTextAreaElement>("textarea")?.value, "Focus B");
		assert.equal(h.container.textContent?.includes("Saved"), false);
	});

	it("ignores stale saveFocus PATCH error after switching chatId", async () => {
		const chatAPatch = deferred<Response>();
		const h = await mountHarness({
			chatId: "chat-a",
			fetchImpl: async (input, init) => {
				const url = requestUrl(input);
				if (url === "/api/chats/chat-a/course" && init?.method === "PATCH") {
					return chatAPatch.promise;
				}
				if (url === "/api/chats/chat-a/course") {
					return jsonResponse({
						material: { files: [], methods: [], conflicts: [], examFocus: "Focus A" },
						nodes: [],
					} satisfies CourseResponse);
				}
				if (url === "/api/chats/chat-b/course") {
					return jsonResponse({
						material: { files: [], methods: [], conflicts: [], examFocus: "Focus B" },
						nodes: [],
					} satisfies CourseResponse);
				}
				throw new Error(`Unexpected fetch: ${url}`);
			},
		});
		const textarea = h.doc.querySelector<HTMLTextAreaElement>("textarea")!;

		await setTextareaValue(h.win, textarea, "Edited A");
		await blurElement(h.win, textarea);

		await h.rerender("chat-b");
		assert.equal(h.doc.querySelector<HTMLTextAreaElement>("textarea")?.value, "Focus B");

		chatAPatch.resolve(jsonResponse({ error: "Keep it under 1,500 characters." }, 400));
		await flush();

		assert.equal(h.container.textContent?.includes("Keep it under 1,500 characters."), false);
		assert.equal(h.doc.querySelector<HTMLTextAreaElement>("textarea")?.value, "Focus B");
	});

	it("ignores stale refresh GET resolution after switching chatId", async () => {
		let chatAGetCount = 0;
		const staleChatAGet = deferred<Response>();
		const h = await mountHarness({
			chatId: "chat-a",
			fetchImpl: async (input) => {
				const url = requestUrl(input);
				if (url === "/api/chats/chat-a/course") {
					chatAGetCount++;
					if (chatAGetCount === 1) {
						return jsonResponse({
							material: { files: [], methods: [], conflicts: [], examFocus: "Focus A" },
							nodes: [],
						} satisfies CourseResponse);
					}
					return staleChatAGet.promise;
				}
				if (url === "/api/chats/chat-b/course") {
					return jsonResponse({
						material: { files: [], methods: [], conflicts: [], examFocus: "Focus B" },
						nodes: [],
					} satisfies CourseResponse);
				}
				throw new Error(`Unexpected fetch: ${url}`);
			},
		});
		assert.equal(h.doc.querySelector<HTMLTextAreaElement>("textarea")?.value, "Focus A");

		h.emitEvent("course-material-changed", { chatId: "chat-a" });
		await flush();
		assert.equal(chatAGetCount, 2);

		await h.rerender("chat-b");
		assert.equal(h.doc.querySelector<HTMLTextAreaElement>("textarea")?.value, "Focus B");

		staleChatAGet.resolve(jsonResponse({
			material: { files: [], methods: [], conflicts: [], examFocus: "Stale A" },
			nodes: [],
		} satisfies CourseResponse));
		await flush();

		assert.equal(h.doc.querySelector<HTMLTextAreaElement>("textarea")?.value, "Focus B");
	});
});
