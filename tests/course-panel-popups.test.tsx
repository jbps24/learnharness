import React, { act, type ReactNode } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { createRoot } from "react-dom/client";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";
import { SessionCourseFiles } from "../components/session-course-files.tsx";
import { ExamFocusDialog } from "../components/exam-focus-dialog.tsx";
import { PluginsProvider, createPluginWindowOwner } from "../components/plugins.tsx";
import { ToolPartRenderer, reservedToolRendererNames } from "../components/plugin-renderers.tsx";
import type { CourseMaterial, HowILearn, LhViewPart } from "../src/core/index.ts";

interface CourseResponse {
	material: CourseMaterial | null;
	nodes: Array<{ id: string; title: string }>;
}

type DomWindow = ReturnType<typeof parseHTML>["window"];

const PLACEHOLDER =
	'What does your examiner focus on? E.g. "Oral exam; every question starts from a block diagram: draw it and explain each block."';
const EMPTY_LIST_TEXT =
	"Nothing yet. The teacher adds what it learns about how you like to learn, or add your own.";
const REACH_ERROR = "Couldn't reach the app. Try again.";

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
	await cleanup?.();
	cleanup = undefined;
});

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

function requestUrl(input: string | URL | Request): string {
	return typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
}

function findButtonByText(root: ParentNode, needle: string): HTMLButtonElement {
	const button = [...root.querySelectorAll("button")].find((el) => el.textContent?.trim() === needle)
		?? [...root.querySelectorAll("button")].find((el) => el.textContent?.includes(needle));
	assert.ok(button, `Expected button ${JSON.stringify(needle)}`);
	return button as HTMLButtonElement;
}

function setInputValue(win: DomWindow, input: HTMLInputElement, value: string) {
	const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")?.set;
	if (setter) setter.call(input, value);
	else input.value = value;
	input.dispatchEvent(new win.Event("input", { bubbles: true }));
}

async function setTextareaValue(win: DomWindow, textarea: HTMLTextAreaElement, value: string) {
	await act(async () => {
		textarea.dispatchEvent(new win.Event("focusin", { bubbles: true }));
		const setter = Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value")?.set;
		if (setter) setter.call(textarea, value);
		else textarea.value = value;
		textarea.dispatchEvent(new win.Event("input", { bubbles: true }));
		textarea.dispatchEvent(new win.Event("keyup", { bubbles: true }));
	});
}

async function pressEscape(win: DomWindow, doc: Document) {
	await act(async () => {
		const escape = () => Object.assign(new win.Event("keydown", { bubbles: true, cancelable: true }), { key: "Escape" });
		win.dispatchEvent(escape());
		doc.dispatchEvent(escape());
	});
	await flush();
	await flush();
}

async function mountPopupUi(
	element: ReactNode,
	options: {
		fetchImpl: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
		withPlugins?: boolean;
	},
) {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const win = dom.window;
	const doc = dom.document;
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
		KeyboardEvent: win.KeyboardEvent,
		MouseEvent: win.MouseEvent,
		CustomEvent: win.CustomEvent,
		MutationObserver: win.MutationObserver,
		requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0),
		cancelAnimationFrame: (id: number) => clearTimeout(id),
		fetch: options.fetchImpl,
		IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries(globals)) {
		saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}

	let owner: ReturnType<typeof createPluginWindowOwner> | undefined;
	if (options.withPlugins) {
		owner = createPluginWindowOwner({
			reservedCodeBlockLanguages: ["mermaid"],
			reservedToolNames: reservedToolRendererNames(),
			fetch: async () => Response.json({ plugins: [], directory: "/fixture/plugins" }),
			importModule: async () => ({ activate() {} }),
			pathname: () => "/",
			navigate() {},
		});
		(win as unknown as { __lhPluginWindow: typeof owner }).__lhPluginWindow = owner;
	}

	const router = { bfcacheId: "fixture", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };
	const container = doc.getElementById("root")!;
	const root = createRoot(container);

	const wrap = (node: ReactNode) => (
		<AppRouterContext.Provider value={router}>
			<PathnameContext.Provider value="/">
				<InteractionLayersProvider>
					<ServerEventsProvider connect={() => source}>
						{options.withPlugins ? <PluginsProvider>{node}</PluginsProvider> : node}
					</ServerEventsProvider>
				</InteractionLayersProvider>
			</PathnameContext.Provider>
		</AppRouterContext.Provider>
	);

	await act(async () => {
		root.render(wrap(element));
	});
	await flush();

	cleanup = async () => {
		await act(async () => {
			root.unmount();
		});
		await flush();
		await new Promise((resolve) => setTimeout(resolve, 50));
		await owner?.manager.dispose();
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

async function openRowPopup(doc: Document, ariaLabel: string): Promise<HTMLElement> {
	const button = doc.querySelector<HTMLButtonElement>(`button[aria-label="${ariaLabel}"]`);
	assert.ok(button, `Expected button with aria-label ${JSON.stringify(ariaLabel)}`);
	await act(async () => {
		button.click();
	});
	await flush();
	const dialog = doc.querySelector<HTMLElement>('[role="dialog"]');
	assert.ok(dialog, `Expected dialog to open for ${ariaLabel}`);
	return dialog;
}

describe("Course panel pop-ups", () => {
	// plan 060 part 1: rows render with no files, How I learn above Exam focus, and keep pop-up content out of sidebar
	it("renders How I learn above Exam focus with no files and without inline editor or textarea", async () => {
		const course: CourseResponse = { material: null, nodes: [] };
		const profile: HowILearn = { revision: 1, entries: [{ id: "e1", text: "Go slow" }] };

		const h = await mountPopupUi(<SessionCourseFiles chatId="chat-1" active={true} />, {
			fetchImpl: async (input) => (requestUrl(input) === "/api/how-i-learn" ? jsonResponse(profile) : jsonResponse(course)),
		});

		const text = h.container.textContent ?? "";
		const howIdx = text.indexOf("How I learn · on · 1");
		const focusIdx = text.indexOf("Exam focus · not set");
		assert.ok(howIdx >= 0, "Expected How I learn row");
		assert.ok(focusIdx > howIdx, "Expected How I learn row above Exam focus row");
		assert.equal(text.includes("Go slow"), false);
		assert.equal(text.includes(EMPTY_LIST_TEXT), false);
		assert.equal(h.doc.querySelector('[role="switch"]'), null);
		assert.equal(h.doc.querySelector("textarea"), null);
	});

	// plan 060 part 1: rows sit under the file list, How I learn above Exam focus
	it("renders How I learn then Exam focus after the expanded file list when files exist", async () => {
		const course: CourseResponse = {
			material: {
				files: [{ path: "/course/notes.pdf", addedAt: "2026-11-27T10:00:00.000Z", via: "learner", binding: true, status: "assigned" }],
				methods: [],
				conflicts: [],
			},
			nodes: [],
		};
		const profile: HowILearn = { revision: 1, entries: [] };
		const h = await mountPopupUi(<SessionCourseFiles chatId="chat-1" active={true} />, {
			fetchImpl: async (input) => (requestUrl(input) === "/api/how-i-learn" ? jsonResponse(profile) : jsonResponse(course)),
		});
		await act(async () => {
			findButtonByText(h.container, "Files (1)").click();
		});
		await flush();

		const text = h.container.textContent ?? "";
		const filesIdx = text.indexOf("notes.pdf");
		const howIdx = text.indexOf("How I learn · on · 0");
		const focusIdx = text.indexOf("Exam focus · not set");
		assert.ok(filesIdx >= 0, "Expected expanded file list");
		assert.ok(howIdx > filesIdx, "Expected How I learn row after the file list");
		assert.ok(focusIdx > howIdx, "Expected Exam focus row after How I learn row");
	});

	// plan 060 owner decision 1: only the ⓘ opens the pop-up, not the label or state text
	it("clicking the row label or state text does not open a pop-up", async () => {
		const course: CourseResponse = { material: { files: [], methods: [], conflicts: [] }, nodes: [] };
		const profile: HowILearn = { revision: 1, entries: [] };
		const h = await mountPopupUi(<SessionCourseFiles chatId="chat-1" active={true} />, {
			fetchImpl: async (input) => (requestUrl(input) === "/api/how-i-learn" ? jsonResponse(profile) : jsonResponse(course)),
		});

		for (const needle of ["How I learn · on · 0", "Exam focus · not set"]) {
			const targets = [...h.container.querySelectorAll<HTMLElement>("*")].filter(
				(el) => el.children.length === 0 && el.textContent?.includes(needle.split(" · ")[0]!) && !el.closest("button"),
			);
			assert.ok(targets.length > 0, `Expected row text for ${needle}`);
			for (const el of targets) {
				await act(async () => {
					el.click();
				});
				await flush();
			}
			assert.equal(h.doc.querySelector('[role="dialog"]'), null, `Row text of ${needle} must not open a pop-up`);
		}
	});

	// plan 060 part 1: row texts reflect on/off, entry count, and trimmed Exam focus set/not set
	it("shows on/off/count on How I learn row and set/not set on Exam focus row", async () => {
		let course: CourseResponse = {
			material: { files: [], methods: [], conflicts: [], howILearnOff: true, examFocus: "   \n  " },
			nodes: [],
		};
		let profile: HowILearn = { revision: 0, entries: [] };

		const h = await mountPopupUi(<SessionCourseFiles chatId="chat-1" active={true} />, {
			fetchImpl: async (input) => (requestUrl(input) === "/api/how-i-learn" ? jsonResponse(profile) : jsonResponse(course)),
		});

		assert.ok(h.container.textContent?.includes("How I learn · off · 0"));
		assert.ok(h.container.textContent?.includes("Exam focus · not set"));

		course = {
			material: { files: [], methods: [], conflicts: [], examFocus: "  Oral exam  " },
			nodes: [],
		};
		profile = {
			revision: 1,
			entries: [
				{ id: "e1", text: "Examples first" },
				{ id: "e2", text: "Short steps" },
			],
		};
		h.emitEvent("course-material-changed", { chatId: "chat-1" });
		h.emitEvent("how-i-learn-changed", {});
		await flush();

		assert.ok(h.container.textContent?.includes("How I learn · on · 2"));
		assert.ok(h.container.textContent?.includes("Exam focus · set"));
	});

	// plan 060 part 1: ⓘ buttons with aria-label Open How I learn and Open Exam focus open each pop-up
	it("opens How I learn and Exam focus pop-ups via their info buttons", async () => {
		const course: CourseResponse = { material: { files: [], methods: [], conflicts: [] }, nodes: [] };
		const profile: HowILearn = { revision: 1, entries: [] };

		const h = await mountPopupUi(<SessionCourseFiles chatId="chat-1" active={true} />, {
			fetchImpl: async (input) => (requestUrl(input) === "/api/how-i-learn" ? jsonResponse(profile) : jsonResponse(course)),
		});

		const howDialog = await openRowPopup(h.doc, "Open How I learn");
		assert.ok(howDialog.textContent?.includes("How I learn"));
		await act(async () => {
			findButtonByText(howDialog, "Cancel").click();
		});
		await flush();
		assert.equal(h.doc.querySelector('[role="dialog"]'), null);

		const focusDialog = await openRowPopup(h.doc, "Open Exam focus");
		assert.ok(focusDialog.textContent?.includes("Exam focus"));
	});

	// plan 060 part 1: switch in How I learn pop-up PATCHes right away, rolls back on failure, and Cancel keeps switch change
	it("How I learn switch PATCHes immediately, rolls back on failure, and survives Cancel", async () => {
		let patchOk = true;
		const patches: Array<{ url: string; body: unknown }> = [];
		let puts = 0;
		const course: CourseResponse = { material: { files: [], methods: [], conflicts: [] }, nodes: [] };
		const profile: HowILearn = { revision: 1, entries: [{ id: "e1", text: "Original" }] };

		const h = await mountPopupUi(<SessionCourseFiles chatId="chat-sw" active={true} />, {
			fetchImpl: async (input, init) => {
				const url = requestUrl(input);
				if (init?.method === "PATCH") {
					patches.push({ url, body: JSON.parse(String(init.body)) });
					return patchOk ? jsonResponse({ ok: true }) : jsonResponse({ error: "fail" }, 500);
				}
				if (init?.method === "PUT") {
					puts++;
					return jsonResponse(profile);
				}
				if (url === "/api/how-i-learn") return jsonResponse(profile);
				return jsonResponse(course);
			},
		});

		const dialog = await openRowPopup(h.doc, "Open How I learn");
		const text = dialog.textContent ?? "";
		const titleIdx = text.indexOf("How I learn");
		const swIdx = text.indexOf("Use in this chat");
		const hintIdx = text.indexOf("Applies to all your chats.");
		assert.ok(titleIdx >= 0 && swIdx > titleIdx && hintIdx > swIdx, "Expected switch under title and above hint");

		const sw = dialog.querySelector<HTMLElement>('[role="switch"]')!;
		assert.ok(sw);
		assert.equal(sw.getAttribute("aria-checked"), "true");

		patchOk = false;
		await act(async () => {
			sw.click();
		});
		await flush();
		assert.equal(patches.length, 1);
		assert.equal(sw.getAttribute("aria-checked"), "true", "Failed PATCH rolls switch back");

		patchOk = true;
		await act(async () => {
			sw.click();
		});
		await flush();
		assert.deepEqual(patches[1], { url: "/api/chats/chat-sw/course", body: { howILearn: false } });
		assert.equal(sw.getAttribute("aria-checked"), "false");

		const input = dialog.querySelector<HTMLInputElement>("input")!;
		await act(async () => {
			setInputValue(h.win, input, "Unsaved list edit");
		});
		await act(async () => {
			findButtonByText(dialog, "Cancel").click();
		});
		await flush();

		assert.equal(puts, 0);
		assert.ok(h.container.textContent?.includes("How I learn · off · 1"), "Cancel keeps the switch change");
	});

	// plan 060 part 1: empty-list text shows in How I learn pop-up when there are no rows
	it("shows empty-list text in How I learn pop-up only when there are no rows", async () => {
		const course: CourseResponse = { material: { files: [], methods: [], conflicts: [] }, nodes: [] };
		let profile: HowILearn = { revision: 0, entries: [] };

		const h = await mountPopupUi(<SessionCourseFiles chatId="chat-1" active={true} />, {
			fetchImpl: async (input) => (requestUrl(input) === "/api/how-i-learn" ? jsonResponse(profile) : jsonResponse(course)),
		});

		const dialog = await openRowPopup(h.doc, "Open How I learn");
		assert.ok(dialog.textContent?.includes(EMPTY_LIST_TEXT));

		await act(async () => {
			findButtonByText(dialog, "Add").click();
		});
		assert.equal(dialog.textContent?.includes(EMPTY_LIST_TEXT), false);
	});

	// plan 060 part 1: chat card Edit pop-up has no switch
	it("HowILearnCard Edit pop-up renders without the Use in this chat switch", async () => {
		const part: LhViewPart = {
			type: "tool-how_i_learn",
			toolCallId: "call-1",
			state: "output-available",
			output: { action: "add", id: "e1", text: "Worked examples first" },
		};
		const h = await mountPopupUi(<ToolPartRenderer part={part} />, {
			withPlugins: true,
			fetchImpl: async () => jsonResponse({ revision: 1, entries: [{ id: "e1", text: "Worked examples first" }] }),
		});

		await act(async () => {
			findButtonByText(h.container, "Edit").click();
		});
		await flush();

		const dialog = h.doc.querySelector('[role="dialog"]')!;
		assert.ok(dialog);
		assert.equal(dialog.querySelector('[role="switch"]'), null);
		assert.equal(dialog.textContent?.includes("Use in this chat"), false);
	});

	// plan 060 part 1: Exam focus pop-up shows 6-row textarea, placeholder, and {length} / 1500 counter
	it("Exam focus pop-up renders 6-row textarea, placeholder, and live character counter", async () => {
		const course: CourseResponse = { material: { files: [], methods: [], conflicts: [] }, nodes: [] };
		const h = await mountPopupUi(<SessionCourseFiles chatId="chat-1" active={true} />, {
			fetchImpl: async () => jsonResponse(course),
		});

		const dialog = await openRowPopup(h.doc, "Open Exam focus");
		const textarea = dialog.querySelector<HTMLTextAreaElement>("textarea")!;
		assert.ok(textarea);
		assert.equal(textarea.getAttribute("rows"), "6");
		assert.equal(textarea.getAttribute("placeholder"), PLACEHOLDER);
		assert.ok(dialog.textContent?.includes("0 / 1500"));

		await setTextareaValue(h.win, textarea, "Block diagrams");
		assert.ok(dialog.textContent?.includes("14 / 1500"));

		await setTextareaValue(h.win, textarea, "a".repeat(1500));
		assert.ok(dialog.textContent?.includes("1500 / 1500"));
	});

	// plan 060 part 1: Exam focus Save PATCHes and closes on 2xx; error shows in pop-up and keeps it open
	it("Exam focus Save PATCHes and closes on 2xx, and keeps pop-up open on error", async () => {
		let mode: "route-error" | "network-error" | "ok" = "route-error";
		const patches: Array<{ url: string; body: unknown }> = [];
		const course: CourseResponse = { material: { files: [], methods: [], conflicts: [] }, nodes: [] };

		const h = await mountPopupUi(<SessionCourseFiles chatId="chat-ef" active={true} />, {
			fetchImpl: async (input, init) => {
				const url = requestUrl(input);
				if (init?.method === "PATCH") {
					patches.push({ url, body: JSON.parse(String(init.body)) });
					if (mode === "route-error") return jsonResponse({ error: "Keep it under 1,500 characters." }, 400);
					if (mode === "network-error") throw new Error("offline");
					return jsonResponse({ ok: true });
				}
				return jsonResponse(course);
			},
		});

		const dialog = await openRowPopup(h.doc, "Open Exam focus");
		const textarea = dialog.querySelector<HTMLTextAreaElement>("textarea")!;
		await setTextareaValue(h.win, textarea, "x".repeat(1501));
		await act(async () => {
			findButtonByText(dialog, "Save").click();
		});
		await flush();
		assert.ok(h.doc.querySelector('[role="dialog"]'), "Pop-up stays open on route error");
		assert.ok(dialog.textContent?.includes("Keep it under 1,500 characters."));

		mode = "network-error";
		await setTextareaValue(h.win, textarea, "Oral exam");
		await act(async () => {
			findButtonByText(dialog, "Save").click();
		});
		await flush();
		assert.ok(h.doc.querySelector('[role="dialog"]'), "Pop-up stays open on network error");
		assert.ok(dialog.textContent?.includes(REACH_ERROR));

		mode = "ok";
		await act(async () => {
			findButtonByText(dialog, "Save").click();
		});
		await flush();
		assert.equal(h.doc.querySelector('[role="dialog"]'), null, "Pop-up closes on 2xx Save");
		assert.deepEqual(patches[2], { url: "/api/chats/chat-ef/course", body: { examFocus: "Oral exam" } });
	});

	// plan 060 part 1: Cancel and Esc close without saving and drop unsaved edits
	it("Exam focus Cancel and Escape close without PATCH and drop unsaved edits", async () => {
		const patches: unknown[] = [];
		const course: CourseResponse = {
			material: { files: [], methods: [], conflicts: [], examFocus: "Saved focus" },
			nodes: [],
		};

		const h = await mountPopupUi(<SessionCourseFiles chatId="chat-1" active={true} />, {
			fetchImpl: async (_input, init) => {
				if (init?.method === "PATCH") patches.push(init.body);
				return jsonResponse(course);
			},
		});

		const dialog1 = await openRowPopup(h.doc, "Open Exam focus");
		await setTextareaValue(h.win, dialog1.querySelector("textarea")!, "Draft 1");
		await act(async () => {
			findButtonByText(dialog1, "Cancel").click();
		});
		await flush();
		assert.equal(h.doc.querySelector('[role="dialog"]'), null);
		assert.equal(patches.length, 0);

		const dialog2 = await openRowPopup(h.doc, "Open Exam focus");
		assert.equal(dialog2.querySelector<HTMLTextAreaElement>("textarea")?.value, "Saved focus");
		await setTextareaValue(h.win, dialog2.querySelector("textarea")!, "Draft 2");
		await pressEscape(h.win, h.doc);
		assert.equal(h.doc.querySelector('[role="dialog"]'), null);
		assert.equal(patches.length, 0);

		const dialog3 = await openRowPopup(h.doc, "Open Exam focus");
		assert.equal(dialog3.querySelector<HTMLTextAreaElement>("textarea")?.value, "Saved focus");
		await act(async () => {
			findButtonByText(dialog3, "Cancel").click();
		});
		await flush();
	});

	// plan 060 part 1: server update replaces an untouched draft and keeps an edited one
	it("replaces an untouched Exam focus draft on course-material-changed and keeps an edited draft", async () => {
		let course: CourseResponse = {
			material: { files: [], methods: [], conflicts: [], examFocus: "Initial" },
			nodes: [],
		};

		const h = await mountPopupUi(<SessionCourseFiles chatId="chat-1" active={true} />, {
			fetchImpl: async () => jsonResponse(course),
		});

		const dialog = await openRowPopup(h.doc, "Open Exam focus");
		const textarea = dialog.querySelector<HTMLTextAreaElement>("textarea")!;
		assert.equal(textarea.value, "Initial");

		course = {
			material: { files: [], methods: [], conflicts: [], examFocus: "From server" },
			nodes: [],
		};
		h.emitEvent("course-material-changed", { chatId: "chat-1" });
		await flush();
		assert.equal(textarea.value, "From server");

		await setTextareaValue(h.win, textarea, "Edited by learner");
		course = {
			material: { files: [], methods: [], conflicts: [], examFocus: "Later server" },
			nodes: [],
		};
		h.emitEvent("course-material-changed", { chatId: "chat-1" });
		await flush();
		assert.equal(textarea.value, "Edited by learner");
	});

	function createDeferred<T>() {
		let resolve!: (value: T) => void;
		let reject!: (reason?: unknown) => void;
		const promise = new Promise<T>((res, rej) => {
			resolve = res;
			reject = rej;
		});
		return { promise, resolve, reject };
	}

	// plan 060 / X-0(2): in-flight Exam focus Save is ignored after Cancel, Esc, or reopening
	it("ignores in-flight Exam focus Save when cancelled, escaped, or reopened", async () => {
		const course: CourseResponse = {
			material: { files: [], methods: [], conflicts: [], examFocus: "Initial" },
			nodes: [],
		};
		const patchQueue: Array<ReturnType<typeof createDeferred<Response>>> = [];

		const h = await mountPopupUi(<SessionCourseFiles chatId="chat-1" active={true} />, {
			fetchImpl: async (_input, init) => {
				if (init?.method === "PATCH") {
					const d = createDeferred<Response>();
					patchQueue.push(d);
					return d.promise;
				}
				return jsonResponse(course);
			},
		});

		const dialog1 = await openRowPopup(h.doc, "Open Exam focus");
		await setTextareaValue(h.win, dialog1.querySelector("textarea")!, "First edit");
		await act(async () => {
			findButtonByText(dialog1, "Save").click();
		});
		assert.equal(patchQueue.length, 1);

		await act(async () => {
			findButtonByText(dialog1, "Cancel").click();
		});
		await flush();
		assert.equal(h.doc.querySelector('[role="dialog"]'), null);

		const dialog2 = await openRowPopup(h.doc, "Open Exam focus");
		assert.equal(dialog2.querySelector<HTMLTextAreaElement>("textarea")?.value, "Initial");

		patchQueue[0]!.resolve(jsonResponse({ ok: true }));
		await flush();
		assert.ok(h.doc.querySelector('[role="dialog"]'), "Stale 2xx Save must not close the reopened pop-up");

		await setTextareaValue(h.win, dialog2.querySelector("textarea")!, "Second edit");
		await act(async () => {
			findButtonByText(dialog2, "Save").click();
		});
		assert.equal(patchQueue.length, 2);

		await pressEscape(h.win, h.doc);
		assert.equal(h.doc.querySelector('[role="dialog"]'), null);

		const dialog3 = await openRowPopup(h.doc, "Open Exam focus");
		patchQueue[1]!.resolve(jsonResponse({ error: "Keep it under 1,500 characters." }, 400));
		await flush();
		assert.ok(h.doc.querySelector('[role="dialog"]'));
		assert.equal(dialog3.textContent?.includes("Keep it under 1,500 characters."), false);
		assert.equal(findButtonByText(dialog3, "Save").disabled, false);
	});

	// plan 060 / X-0(2): in-flight Exam focus Save does not call onClose again after Cancel
	it("ExamFocusDialog does not call onClose again when an in-flight Save resolves after Cancel", async () => {
		const patch = createDeferred<Response>();
		let closeCalls = 0;

		const h = await mountPopupUi(
			<ExamFocusDialog open={true} chatId="chat-1" focus="Saved" onClose={() => { closeCalls++; }} />,
			{ fetchImpl: async () => patch.promise },
		);

		const dialog = h.doc.querySelector<HTMLElement>('[role="dialog"]')!;
		assert.ok(dialog);
		await act(async () => {
			findButtonByText(dialog, "Save").click();
		});
		assert.equal(findButtonByText(dialog, "Save").disabled, true);

		await act(async () => {
			findButtonByText(dialog, "Cancel").click();
		});
		assert.equal(closeCalls, 1);

		patch.resolve(jsonResponse({ ok: true }));
		await flush();
		assert.equal(closeCalls, 1);
	});

	// plan 060 / X-0(3): How I learn pop-up shows empty-list text only after a load finishes with zero entries
	it("shows empty-list text in How I learn pop-up only after a load finishes with zero entries", async () => {
		const course: CourseResponse = { material: { files: [], methods: [], conflicts: [] }, nodes: [] };
		const loadFail = createDeferred<Response>();
		const loadEmpty = createDeferred<Response>();
		const loadPendingAfterEmpty = createDeferred<Response>();
		let howCall = 0;

		const h = await mountPopupUi(<SessionCourseFiles chatId="chat-1" active={true} />, {
			fetchImpl: async (input) => {
				if (requestUrl(input) === "/api/how-i-learn") {
					howCall += 1;
					if (howCall === 1) return jsonResponse({ revision: 0, entries: [] });
					if (howCall === 2) return loadFail.promise;
					if (howCall === 3) return loadEmpty.promise;
					return loadPendingAfterEmpty.promise;
				}
				return jsonResponse(course);
			},
		});

		const dialog1 = await openRowPopup(h.doc, "Open How I learn");
		assert.equal(howCall, 2);
		assert.equal(dialog1.textContent?.includes(EMPTY_LIST_TEXT), false, "Must not show empty-list text while loading");

		loadFail.resolve(jsonResponse({ error: "fail" }, 500));
		await flush();
		assert.ok(dialog1.textContent?.includes(REACH_ERROR));
		assert.equal(dialog1.textContent?.includes(EMPTY_LIST_TEXT), false, "Must not show empty-list text after failed load");

		await act(async () => {
			findButtonByText(dialog1, "Cancel").click();
		});
		await flush();

		const dialog2 = await openRowPopup(h.doc, "Open How I learn");
		assert.equal(howCall, 3);
		assert.equal(dialog2.textContent?.includes(EMPTY_LIST_TEXT), false, "Must not show empty-list text while reloading");

		loadEmpty.resolve(jsonResponse({ revision: 1, entries: [] }));
		await flush();
		assert.equal(dialog2.textContent?.includes(REACH_ERROR), false);
		assert.ok(dialog2.textContent?.includes(EMPTY_LIST_TEXT), "Expected empty-list text after load finishes with zero entries");

		await act(async () => {
			findButtonByText(dialog2, "Cancel").click();
		});
		await flush();

		const dialog3 = await openRowPopup(h.doc, "Open How I learn");
		assert.equal(howCall, 4);
		assert.equal(dialog3.textContent?.includes(EMPTY_LIST_TEXT), false, "Must not show stale empty-list text while reloading");

		loadPendingAfterEmpty.resolve(jsonResponse({ error: "fail" }, 500));
		await flush();
		assert.ok(dialog3.textContent?.includes(REACH_ERROR));
		assert.equal(dialog3.textContent?.includes(EMPTY_LIST_TEXT), false, "Must not show empty-list text after failed reload");
	});
});
