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
	Object.assign(win, { getComputedStyle: () => ({ getPropertyValue: () => "", overflow: "visible" }) });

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
		MutationObserver: win.MutationObserver,
		requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0),
		cancelAnimationFrame: (id: number) => clearTimeout(id),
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

function findButtonByText(root: ParentNode, needle: string): HTMLButtonElement {
	const button = [...root.querySelectorAll("button")].find((el) => el.textContent?.trim() === needle)
		?? [...root.querySelectorAll("button")].find((el) => el.textContent?.includes(needle));
	assert.ok(button, `Expected button ${JSON.stringify(needle)}`);
	return button as HTMLButtonElement;
}

async function openExamFocus(doc: Document): Promise<HTMLElement> {
	const button = doc.querySelector<HTMLButtonElement>('button[aria-label="Open Exam focus"]');
	assert.ok(button, "Expected Open Exam focus button");
	await act(async () => {
		button.click();
	});
	await flush();
	const dialog = doc.querySelector<HTMLElement>('[role="dialog"]');
	assert.ok(dialog, "Expected Exam focus dialog to open");
	return dialog;
}

describe("Exam focus save guards", () => {
	// plan 060 part 1: a reply for a chat that is no longer the open one is ignored
	it("ignores stale Save PATCH resolution after switching chatId", async () => {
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
		const dialog = await openExamFocus(h.doc);
		const textarea = dialog.querySelector<HTMLTextAreaElement>("textarea")!;
		assert.equal(textarea.value, "Focus A");

		await setTextareaValue(h.win, textarea, "Edited A");
		await act(async () => {
			findButtonByText(dialog, "Save").click();
		});

		await h.rerender("chat-b");

		chatAPatch.resolve(jsonResponse({ ok: true }));
		await flush();

		chatBGet.resolve(jsonResponse({
			material: { files: [], methods: [], conflicts: [], examFocus: "Focus B" },
			nodes: [],
		} satisfies CourseResponse));
		await flush();

		const dialogB = h.doc.querySelector<HTMLElement>('[role="dialog"]') ?? await openExamFocus(h.doc);
		assert.equal(dialogB.querySelector<HTMLTextAreaElement>("textarea")?.value, "Focus B");
	});

	// plan 060 part 1: a PATCH error for a chat that is no longer the open one is ignored
	it("ignores stale Save PATCH error after switching chatId", async () => {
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
		const dialog = await openExamFocus(h.doc);
		const textarea = dialog.querySelector<HTMLTextAreaElement>("textarea")!;

		await setTextareaValue(h.win, textarea, "Edited A");
		await act(async () => {
			findButtonByText(dialog, "Save").click();
		});

		await h.rerender("chat-b");

		chatAPatch.resolve(jsonResponse({ error: "Keep it under 1,500 characters." }, 400));
		await flush();

		assert.equal(h.doc.body.textContent?.includes("Keep it under 1,500 characters."), false);
		const dialogB = h.doc.querySelector<HTMLElement>('[role="dialog"]') ?? await openExamFocus(h.doc);
		assert.equal(dialogB.querySelector<HTMLTextAreaElement>("textarea")?.value, "Focus B");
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

		h.emitEvent("course-material-changed", { chatId: "chat-a" });
		await flush();
		assert.equal(chatAGetCount, 2);

		await h.rerender("chat-b");

		staleChatAGet.resolve(jsonResponse({
			material: { files: [], methods: [], conflicts: [], examFocus: "Stale A" },
			nodes: [],
		} satisfies CourseResponse));
		await flush();

		const dialogB = await openExamFocus(h.doc);
		assert.equal(dialogB.querySelector<HTMLTextAreaElement>("textarea")?.value, "Focus B");
	});
});
