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

const PLACEHOLDER =
	'What does your examiner focus on? E.g. "Oral exam; every question starts from a block diagram: draw it and explain each block."';
const OVER_CAP_ERROR = "Keep it under 1,500 characters.";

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
	const chatId = options.chatId ?? "chat-1";
	const active = options.active ?? true;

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

function findButtonByText(doc: Document, needle: string): HTMLButtonElement {
	const button = [...doc.querySelectorAll("button")].find((el) => el.textContent?.includes(needle));
	assert.ok(button, `Expected button containing ${JSON.stringify(needle)}`);
	return button as HTMLButtonElement;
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

async function blurElement(win: Window, el: HTMLElement) {
	await act(async () => {
		el.dispatchEvent(new win.Event("focusout", { bubbles: true }));
	});
	await flush();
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

describe("Exam focus field", () => {
	// plan 025 part 3: inactive session renders nothing and does not fetch
	it("inactive session renders no Exam focus field and does not fetch", async () => {
		let fetches = 0;
		const h = await mountHarness({
			active: false,
			fetchImpl: async () => {
				fetches++;
				return jsonResponse({ material: null, nodes: [] });
			},
		});
		assert.equal(fetches, 0);
		assert.equal(h.doc.querySelector("textarea"), null);
		assert.equal(h.container.textContent?.trim(), "");
	});

	// plan 060 part 1: Exam focus row and pop-up textarea with verbatim placeholder render with no files
	it("renders Exam focus row and pop-up textarea with verbatim placeholder when material is null or has no files", async () => {
		let payload: CourseResponse = { material: null, nodes: [] };
		const h = await mountHarness({
			fetchImpl: async () => jsonResponse(payload),
		});
		assert.equal(h.container.textContent?.includes("Files ("), false);
		assert.equal(h.container.textContent?.includes("Exam focus · not set"), true);
		assert.equal(h.doc.querySelector("textarea"), null);

		const dialog = await openExamFocus(h.doc);
		const textarea = dialog.querySelector<HTMLTextAreaElement>("textarea");
		assert.ok(textarea, "Expected Exam focus textarea in pop-up when material is null");
		assert.equal(textarea.getAttribute("placeholder"), PLACEHOLDER);
		assert.equal(textarea.value, "");

		payload = { material: { files: [], methods: [], conflicts: [] }, nodes: [] };
		h.emitEvent("course-material-changed", { chatId: "chat-1" });
		await flush();
		assert.equal(h.container.textContent?.includes("Files ("), false);
		assert.ok(dialog.querySelector("textarea"), "Expected Exam focus textarea when files array is empty");
	});

	// plan 060 part 1: Exam focus row appears under the file list
	it("renders Exam focus row under the file list when files exist", async () => {
		const data: CourseResponse = {
			material: {
				files: [
					{ path: "/course/notes.pdf", addedAt: "2026-11-27T10:00:00.000Z", via: "learner", binding: true, status: "assigned" },
				],
				methods: [],
				conflicts: [],
			},
			nodes: [],
		};
		const h = await mountHarness({
			fetchImpl: async () => jsonResponse(data),
		});
		await act(async () => {
			findButtonByText(h.doc, "Files (1)").click();
		});
		const text = h.container.textContent ?? "";
		const fileIdx = text.indexOf("notes.pdf");
		const focusIdx = text.indexOf("Exam focus");
		assert.ok(fileIdx >= 0, "Expected file list item");
		assert.ok(focusIdx > fileIdx, "Expected Exam focus under the file list");
		const dialog = await openExamFocus(h.doc);
		assert.ok(dialog.querySelector("textarea"));
	});

	// plan 060 part 1: loads from the course GET and updates untouched draft on course-material-changed
	it("loads Exam focus from the course GET and updates on course-material-changed", async () => {
		let payload: CourseResponse = {
			material: {
				files: [],
				methods: [],
				conflicts: [],
				examFocus: "Oral exam; draw block diagrams.",
			},
			nodes: [],
		};
		const h = await mountHarness({
			chatId: "chat-1",
			fetchImpl: async () => jsonResponse(payload),
		});
		const dialog = await openExamFocus(h.doc);
		const textarea = dialog.querySelector<HTMLTextAreaElement>("textarea");
		assert.ok(textarea);
		assert.equal(textarea.value, "Oral exam; draw block diagrams.");

		payload = {
			material: {
				files: [],
				methods: [],
				conflicts: [],
				examFocus: "Focus on derivations.",
			},
			nodes: [],
		};
		h.emitEvent("course-material-changed", { chatId: "chat-1" });
		await flush();
		assert.equal(textarea.value, "Focus on derivations.");
	});

	// plan 060 part 1: Save PATCHes /api/chats/:id/course and closes
	it("saves on Save via PATCH /api/chats/:id/course and closes", async () => {
		const patches: Array<{ url: string; body: unknown }> = [];
		const h = await mountHarness({
			chatId: "chat-focus",
			fetchImpl: async (input, init) => {
				const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
				if (init?.method === "PATCH") {
					patches.push({ url, body: JSON.parse(String(init.body)) });
					return jsonResponse({ ok: true });
				}
				return jsonResponse({ material: null, nodes: [] });
			},
		});
		const dialog = await openExamFocus(h.doc);
		const textarea = dialog.querySelector<HTMLTextAreaElement>("textarea")!;
		assert.ok(textarea);

		await setTextareaValue(h.win, textarea, "Prove every lemma.");
		assert.equal(patches.length, 0, "Does not PATCH before Save");

		await act(async () => {
			findButtonByText(h.doc, "Save").click();
		});
		await flush();
		assert.deepEqual(patches, [
			{ url: "/api/chats/chat-focus/course", body: { examFocus: "Prove every lemma." } },
		]);
		assert.equal(h.doc.querySelector('[role="dialog"]'), null);
	});

	// plan 060 part 1: clearing Exam focus and clicking Save sends empty examFocus via PATCH and closes
	it("clearing Exam focus and clicking Save sends empty examFocus via PATCH and closes", async () => {
		const patches: Array<{ url: string; body: unknown }> = [];
		const h = await mountHarness({
			chatId: "chat-clear",
			fetchImpl: async (input, init) => {
				const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
				if (init?.method === "PATCH") {
					patches.push({ url, body: JSON.parse(String(init.body)) });
					return jsonResponse({ ok: true });
				}
				return jsonResponse({
					material: { files: [], methods: [], conflicts: [], examFocus: "Old focus" },
					nodes: [],
				});
			},
		});
		const dialog = await openExamFocus(h.doc);
		const textarea = dialog.querySelector<HTMLTextAreaElement>("textarea")!;
		assert.equal(textarea.value, "Old focus");

		await setTextareaValue(h.win, textarea, "");
		await act(async () => {
			findButtonByText(h.doc, "Save").click();
		});
		await flush();
		assert.deepEqual(patches, [
			{ url: "/api/chats/chat-clear/course", body: { examFocus: "" } },
		]);
		assert.equal(h.doc.querySelector('[role="dialog"]'), null);
	});

	// plan 060 part 1: over the cap the route's error 'Keep it under 1,500 characters.' is shown and pop-up stays open
	it("shows the route's error Keep it under 1,500 characters. on 400 and closes on a subsequent Save", async () => {
		let nextStatus = 400;
		const h = await mountHarness({
			chatId: "chat-cap",
			fetchImpl: async (_input, init) => {
				if (init?.method === "PATCH") {
					if (nextStatus === 400) return jsonResponse({ error: OVER_CAP_ERROR }, 400);
					return jsonResponse({ ok: true });
				}
				return jsonResponse({ material: null, nodes: [] });
			},
		});
		const dialog = await openExamFocus(h.doc);
		const textarea = dialog.querySelector<HTMLTextAreaElement>("textarea")!;
		await setTextareaValue(h.win, textarea, "x".repeat(1501));
		await act(async () => {
			findButtonByText(h.doc, "Save").click();
		});
		await flush();

		assert.equal(dialog.textContent?.includes(OVER_CAP_ERROR), true);
		assert.ok(h.doc.querySelector('[role="dialog"]'));

		nextStatus = 200;
		await setTextareaValue(h.win, textarea, "Short focus");
		await act(async () => {
			findButtonByText(h.doc, "Save").click();
		});
		await flush();

		assert.equal(h.doc.querySelector('[role="dialog"]'), null);
	});
});
