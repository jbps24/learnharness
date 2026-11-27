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

type DomWindow = ReturnType<typeof parseHTML>["window"];

const REACH_ERROR = "Couldn't reach the app. Try again.";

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

async function mountHarness(options: {
	chatId?: string;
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
	const chatId = options.chatId ?? "chat-1";

	await act(async () => {
		root.render(
			<InteractionLayersProvider>
				<ServerEventsProvider connect={() => source}>
					<SessionCourseFiles chatId={chatId} active={true} />
				</ServerEventsProvider>
			</InteractionLayersProvider>,
		);
	});
	await flush();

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
		emitEvent(name: string, payload: unknown) {
			const raw = JSON.stringify(payload);
			for (const cb of listeners.get(name) ?? []) cb(raw);
		},
	};
}

async function focusElement(win: DomWindow, el: HTMLElement) {
	await act(async () => {
		el.dispatchEvent(new win.Event("focusin", { bubbles: true }));
	});
}

async function setTextareaValue(win: DomWindow, textarea: HTMLTextAreaElement, value: string) {
	await act(async () => {
		textarea.dispatchEvent(new win.Event("focusin", { bubbles: true }));
		const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(textarea), "value")?.set
			?? Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value")?.set;
		if (setter) setter.call(textarea, value);
		else textarea.value = value;
		textarea.dispatchEvent(new win.Event("input", { bubbles: true }));
		textarea.dispatchEvent(new win.Event("keyup", { bubbles: true }));
	});
}

async function blurElement(win: DomWindow, el: HTMLElement) {
	await act(async () => {
		el.dispatchEvent(new win.Event("focusout", { bubbles: true }));
	});
	await flush();
}

describe("Exam focus refresh and save errors", () => {
	it("keeps typed text on course-material-changed while typing, then updates on later refresh after blur/save", async () => {
		let payload: CourseResponse = {
			material: {
				files: [],
				methods: [],
				conflicts: [],
				examFocus: "Initial server focus",
			},
			nodes: [],
		};
		const patches: Array<{ examFocus: string }> = [];

		const h = await mountHarness({
			fetchImpl: async (_input, init) => {
				if (init?.method === "PATCH") {
					const body = JSON.parse(String(init.body)) as { examFocus: string };
					patches.push(body);
					return jsonResponse({ ok: true });
				}
				return jsonResponse(payload);
			},
		});

		const textarea = h.doc.querySelector<HTMLTextAreaElement>("textarea");
		assert.ok(textarea);
		assert.equal(textarea.value, "Initial server focus");

		await setTextareaValue(h.win, textarea, "Draft while typing");
		payload = {
			material: {
				files: [],
				methods: [],
				conflicts: [],
				examFocus: "Server update during typing",
			},
			nodes: [],
		};
		h.emitEvent("course-material-changed", { chatId: "chat-1" });
		await flush();
		assert.equal(textarea.value, "Draft while typing", "Refresh must not overwrite while focused/typing");

		await blurElement(h.win, textarea);
		assert.deepEqual(patches, [{ examFocus: "Draft while typing" }]);
		assert.equal(h.container.textContent?.includes("Saved"), true);

		payload = {
			material: {
				files: [],
				methods: [],
				conflicts: [],
				examFocus: "Server update after save",
			},
			nodes: [],
		};
		h.emitEvent("course-material-changed", { chatId: "chat-1" });
		await flush();
		assert.equal(textarea.value, "Server update after save", "Later refresh after blur/save updates to server value");
	});

	it("does not overwrite Exam focus on refresh while focused even before any edit", async () => {
		let payload: CourseResponse = {
			material: {
				files: [],
				methods: [],
				conflicts: [],
				examFocus: "Initial focus",
			},
			nodes: [],
		};

		const h = await mountHarness({
			fetchImpl: async () => jsonResponse(payload),
		});
		const textarea = h.doc.querySelector<HTMLTextAreaElement>("textarea")!;
		assert.equal(textarea.value, "Initial focus");

		await focusElement(h.win, textarea);
		payload = {
			material: {
				files: [],
				methods: [],
				conflicts: [],
				examFocus: "Overwriting update",
			},
			nodes: [],
		};
		h.emitEvent("course-material-changed", { chatId: "chat-1" });
		await flush();
		assert.equal(textarea.value, "Initial focus");
	});

	it("does not overwrite Exam focus if an in-flight refresh finishes after typing started", async () => {
		let resolveRefresh: ((res: Response) => void) | null = null;
		let fetchCount = 0;

		const h = await mountHarness({
			fetchImpl: async () => {
				fetchCount++;
				if (fetchCount === 1) {
					return jsonResponse({
						material: { files: [], methods: [], conflicts: [], examFocus: "Initial" },
						nodes: [],
					});
				}
				return new Promise<Response>((resolve) => {
					resolveRefresh = resolve;
				});
			},
		});

		const textarea = h.doc.querySelector<HTMLTextAreaElement>("textarea")!;
		h.emitEvent("course-material-changed", { chatId: "chat-1" });
		await setTextareaValue(h.win, textarea, "Typed before refresh resolves");

		assert.ok(resolveRefresh);
		await act(async () => {
			resolveRefresh!(jsonResponse({
				material: { files: [], methods: [], conflicts: [], examFocus: "Stale server value" },
				nodes: [],
			}));
		});
		await flush();
		assert.equal(textarea.value, "Typed before refresh resolves");
	});

	it("shows Couldn't reach the app. Try again. on network or non-JSON save failure and preserves unsaved edits across refresh", async () => {
		let mode: "network-error" | "non-json" | "ok" = "network-error";
		let payload: CourseResponse = {
			material: {
				files: [],
				methods: [],
				conflicts: [],
				examFocus: "Original",
			},
			nodes: [],
		};

		const h = await mountHarness({
			fetchImpl: async (_input, init) => {
				if (init?.method === "PATCH") {
					if (mode === "network-error") throw new Error("network down");
					if (mode === "non-json") return new Response("Bad Gateway", { status: 502, headers: { "content-type": "text/plain" } });
					return jsonResponse({ ok: true });
				}
				return jsonResponse(payload);
			},
		});

		const textarea = h.doc.querySelector<HTMLTextAreaElement>("textarea")!;
		await setTextareaValue(h.win, textarea, "Unsaved edit");
		await blurElement(h.win, textarea);

		assert.equal(h.container.textContent?.includes(REACH_ERROR), true);
		assert.equal(h.container.textContent?.includes("Saved"), false);

		payload = {
			material: {
				files: [],
				methods: [],
				conflicts: [],
				examFocus: "Server value during failed save",
			},
			nodes: [],
		};
		h.emitEvent("course-material-changed", { chatId: "chat-1" });
		await flush();
		assert.equal(textarea.value, "Unsaved edit", "Failed save still counts as unsaved edits");

		mode = "non-json";
		await setTextareaValue(h.win, textarea, "Second unsaved edit");
		await blurElement(h.win, textarea);
		assert.equal(h.container.textContent?.includes(REACH_ERROR), true);
		assert.equal(h.container.textContent?.includes("Saved"), false);

		h.emitEvent("course-material-changed", { chatId: "chat-1" });
		await flush();
		assert.equal(textarea.value, "Second unsaved edit");

		mode = "ok";
		await blurElement(h.win, textarea);
		assert.equal(h.container.textContent?.includes(REACH_ERROR), false);
		assert.equal(h.container.textContent?.includes("Saved"), true);

		payload = {
			material: {
				files: [],
				methods: [],
				conflicts: [],
				examFocus: "Synced after recovery",
			},
			nodes: [],
		};
		h.emitEvent("course-material-changed", { chatId: "chat-1" });
		await flush();
		assert.equal(textarea.value, "Synced after recovery");
	});
});
