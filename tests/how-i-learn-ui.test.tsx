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
import { HowILearnDialog } from "../components/how-i-learn-dialog.tsx";
import { PluginsProvider, createPluginWindowOwner } from "../components/plugins.tsx";
import { ToolPartRenderer, reservedToolRendererNames } from "../components/plugin-renderers.tsx";
import type { CourseMaterial, HowILearn, LhViewPart } from "../src/core/index.ts";

interface CourseResponse {
	material: CourseMaterial | null;
	nodes: Array<{ id: string; title: string }>;
}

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

function findSwitch(doc: Document, label: string): HTMLElement {
	const byRole = [...doc.querySelectorAll('[role="switch"]')].find(
		(el) => el.getAttribute("aria-label") === label || el.textContent?.includes(label) || el.closest("label")?.textContent?.includes(label),
	);
	if (byRole) return byRole as HTMLElement;
	const byLabel = [...doc.querySelectorAll("label")].find((el) => el.textContent?.includes(label));
	const input = byLabel?.querySelector<HTMLInputElement>('input[type="checkbox"]')
		?? doc.querySelector<HTMLInputElement>(`input[type="checkbox"][aria-label="${label}"]`);
	assert.ok(input, `Expected switch for ${JSON.stringify(label)}`);
	return input;
}

function isSwitchChecked(el: HTMLElement): boolean {
	if (el.getAttribute("role") === "switch") {
		return el.getAttribute("aria-checked") === "true" || (el as HTMLInputElement).checked === true;
	}
	return (el as HTMLInputElement).checked;
}

function setInputValue(win: Window, input: HTMLInputElement, value: string) {
	const setter = Object.getOwnPropertyDescriptor((win as unknown as { HTMLInputElement: typeof HTMLInputElement }).HTMLInputElement.prototype, "value")?.set;
	if (setter) setter.call(input, value);
	else input.value = value;
	input.dispatchEvent(new win.Event("input", { bubbles: true }));
}

async function mountUi(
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
		Event: win.Event,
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
		await owner?.manager.dispose();
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};

	return {
		win,
		doc,
		container,
		async rerender(next: ReactNode) {
			await act(async () => {
				root.render(wrap(next));
			});
			await flush();
		},
		emitEvent(name: string, payload: unknown) {
			const raw = JSON.stringify(payload);
			for (const cb of listeners.get(name) ?? []) cb(raw);
		},
	};
}

async function openHowILearn(doc: Document): Promise<HTMLElement> {
	const button = doc.querySelector<HTMLButtonElement>('button[aria-label="Open How I learn"]');
	assert.ok(button, "Expected Open How I learn button");
	await act(async () => {
		button.click();
	});
	await flush();
	const dialog = doc.querySelector<HTMLElement>('[role="dialog"]');
	assert.ok(dialog, "Expected How I learn dialog to open");
	return dialog;
}

describe("SessionCourseFiles — How I learn row and pop-up", () => {
	// plan 060 part 1: Sidebar row (above Exam focus) shows How I learn · on · {n}, and ⓘ opens pop-up with entries
	it("renders How I learn row above Exam focus and opens pop-up with entries", async () => {
		const course: CourseResponse = { material: { files: [], methods: [], conflicts: [] }, nodes: [] };
		const profile: HowILearn = {
			revision: 1,
			entries: [
				{ id: "e1", text: "Prefer concrete examples first" },
				{ id: "e2", text: "Short quizzes after each step" },
			],
		};

		const h = await mountUi(<SessionCourseFiles chatId="chat-1" active={true} />, {
			fetchImpl: async (input) => {
				const url = requestUrl(input);
				if (url === "/api/how-i-learn") return jsonResponse(profile);
				return jsonResponse(course);
			},
		});

		const text = h.container.textContent ?? "";
		const howIdx = text.indexOf("How I learn · on · 2");
		const focusIdx = text.indexOf("Exam focus · not set");
		assert.ok(howIdx >= 0, "Expected How I learn row");
		assert.ok(focusIdx > howIdx, "Expected How I learn above Exam focus");

		const dialog = await openHowILearn(h.doc);
		const values = [...dialog.querySelectorAll<HTMLInputElement>("input")].map((i) => i.value);
		assert.deepEqual(values, ["Prefer concrete examples first", "Short quizzes after each step"]);
	});

	// plan 060 part 1: Empty list text moves into the pop-up and shows when there are no rows
	it("renders empty state text inside the How I learn pop-up when the list is empty", async () => {
		const course: CourseResponse = { material: { files: [], methods: [], conflicts: [] }, nodes: [] };
		const profile: HowILearn = { revision: 0, entries: [] };

		const h = await mountUi(<SessionCourseFiles chatId="chat-1" active={true} />, {
			fetchImpl: async (input) => (requestUrl(input) === "/api/how-i-learn" ? jsonResponse(profile) : jsonResponse(course)),
		});

		const dialog = await openHowILearn(h.doc);
		assert.ok(
			dialog.textContent?.includes("Nothing yet. The teacher adds what it learns about how you like to learn, or add your own."),
			"Expected empty state text in pop-up",
		);
	});

	// plan 060 part 1: Switch Use in this chat inside the How I learn pop-up reflects howILearnOff and PATCHes /api/chats/[id]/course with { howILearn: boolean }
	it("Use in this chat switch in pop-up reflects howILearnOff and PATCHes { howILearn }", async () => {
		let course: CourseResponse = { material: { files: [], methods: [], conflicts: [] }, nodes: [] };
		const profile: HowILearn = { revision: 1, entries: [{ id: "e1", text: "Go slow" }] };
		const patches: Array<{ url: string; body: unknown }> = [];

		const h = await mountUi(<SessionCourseFiles chatId="chat-sw" active={true} />, {
			fetchImpl: async (input, init) => {
				const url = requestUrl(input);
				if (init?.method === "PATCH") {
					patches.push({ url, body: JSON.parse(String(init.body)) });
					return jsonResponse({ ok: true });
				}
				if (url === "/api/how-i-learn") return jsonResponse(profile);
				return jsonResponse(course);
			},
		});

		await openHowILearn(h.doc);
		const sw = findSwitch(h.doc, "Use in this chat");
		assert.equal(isSwitchChecked(sw), true, "Switch is on by default");

		await act(async () => {
			sw.click();
		});
		await flush();
		assert.deepEqual(patches[0], {
			url: "/api/chats/chat-sw/course",
			body: { howILearn: false },
		});

		course = { material: { files: [], methods: [], conflicts: [], howILearnOff: true }, nodes: [] };
		h.emitEvent("course-material-changed", { chatId: "chat-sw" });
		await flush();
		assert.equal(isSwitchChecked(findSwitch(h.doc, "Use in this chat")), false, "Switch reflects howILearnOff");

		await act(async () => {
			findSwitch(h.doc, "Use in this chat").click();
		});
		await flush();
		assert.deepEqual(patches[1], {
			url: "/api/chats/chat-sw/course",
			body: { howILearn: true },
		});
	});

	// plan 060 part 1: The row re-reads on the how-i-learn-changed event
	it("re-reads GET /api/how-i-learn when how-i-learn-changed arrives", async () => {
		const course: CourseResponse = { material: { files: [], methods: [], conflicts: [] }, nodes: [] };
		let profile: HowILearn = { revision: 1, entries: [] };

		const h = await mountUi(<SessionCourseFiles chatId="chat-1" active={true} />, {
			fetchImpl: async (input) => (requestUrl(input) === "/api/how-i-learn" ? jsonResponse(profile) : jsonResponse(course)),
		});
		assert.ok(h.container.textContent?.includes("How I learn · on · 0"));

		profile = { revision: 2, entries: [{ id: "e1", text: "Use analogies" }] };
		h.emitEvent("how-i-learn-changed", {});
		await flush();
		assert.ok(h.container.textContent?.includes("How I learn · on · 1"));
	});

	// plan 060 part 1: Panel Open How I learn button opens the How I learn dialog
	it("clicking Open How I learn in the panel opens the How I learn dialog", async () => {
		const course: CourseResponse = { material: { files: [], methods: [], conflicts: [] }, nodes: [] };
		const profile: HowILearn = { revision: 1, entries: [{ id: "e1", text: "Use analogies" }] };

		const h = await mountUi(<SessionCourseFiles chatId="chat-1" active={true} />, {
			fetchImpl: async (input) => (requestUrl(input) === "/api/how-i-learn" ? jsonResponse(profile) : jsonResponse(course)),
		});

		const dialog = await openHowILearn(h.doc);
		assert.ok(dialog.textContent?.includes("How I learn"));
		assert.ok(dialog.textContent?.includes("Applies to all your chats. A chat's Exam focus wins where they disagree."));
	});
});

describe("HowILearnDialog", () => {
	// plan 059 part 3: Dialog loads GET /api/how-i-learn on open, shows title How I learn, hint, row text fields, and Cancel closes without saving
	it("loads on open, shows title, hint, and entries, and Cancel closes without PUT", async () => {
		const profile: HowILearn = { revision: 3, entries: [{ id: "e1", text: "Draw diagrams" }] };
		let puts = 0;
		let closed = 0;

		const h = await mountUi(<HowILearnDialog open={true} onClose={() => { closed++; }} />, {
			fetchImpl: async (_input, init) => {
				if (init?.method === "PUT") puts++;
				return jsonResponse(profile);
			},
		});

		const dialog = h.doc.querySelector('[role="dialog"]');
		assert.ok(dialog, "Expected open dialog");
		assert.ok(dialog.textContent?.includes("How I learn"));
		assert.ok(dialog.textContent?.includes("Applies to all your chats. A chat's Exam focus wins where they disagree."));
		const inputs = [...dialog.querySelectorAll<HTMLInputElement>("input")];
		assert.equal(inputs.length, 1);
		assert.equal(inputs[0]!.value, "Draw diagrams");

		await act(async () => {
			findButtonByText(dialog, "Cancel").click();
		});
		assert.equal(closed, 1);
		assert.equal(puts, 0);
	});

	// plan 059 part 3: Dialog Add and editing rows, Save sends PUT /api/how-i-learn with { revision, entries } and closes on success
	it("adds and edits entries and Save PUTs with the loaded revision", async () => {
		const profile: HowILearn = { revision: 5, entries: [{ id: "e1", text: "Old rule" }] };
		const puts: Array<{ url: string; body: unknown }> = [];
		let closed = 0;

		const h = await mountUi(<HowILearnDialog open={true} onClose={() => { closed++; }} />, {
			fetchImpl: async (input, init) => {
				const url = requestUrl(input);
				if (init?.method === "PUT") {
					const body = JSON.parse(String(init.body));
					puts.push({ url, body });
					return jsonResponse({ revision: 6, entries: [{ id: "e1", text: "Updated rule" }, { id: "e2", text: "New rule" }] });
				}
				return jsonResponse(profile);
			},
		});

		const dialog = h.doc.querySelector('[role="dialog"]')!;
		await act(async () => {
			findButtonByText(dialog, "Add").click();
		});
		const inputs = [...dialog.querySelectorAll<HTMLInputElement>("input")];
		assert.equal(inputs.length, 2);

		await act(async () => {
			setInputValue(h.win, inputs[0]!, "Updated rule");
			setInputValue(h.win, inputs[1]!, "New rule");
		});
		await act(async () => {
			findButtonByText(dialog, "Save").click();
		});
		await flush();

		assert.equal(puts.length, 1);
		assert.equal(puts[0]!.url, "/api/how-i-learn");
		assert.deepEqual(puts[0]!.body, {
			revision: 5,
			entries: [{ id: "e1", text: "Updated rule" }, { text: "New rule" }],
		});
		assert.equal(closed, 1);
	});

	// plan 059 part 3: Dialog Delete removes the row and Save PUTs the remaining entries
	it("deletes an entry row and omits it from Save PUT", async () => {
		const profile: HowILearn = {
			revision: 2,
			entries: [
				{ id: "e1", text: "Keep me" },
				{ id: "e2", text: "Delete me" },
			],
		};
		let putBody: unknown;

		const h = await mountUi(<HowILearnDialog open={true} onClose={() => {}} />, {
			fetchImpl: async (_input, init) => {
				if (init?.method === "PUT") {
					putBody = JSON.parse(String(init.body));
					return jsonResponse({ revision: 3, entries: [{ id: "e1", text: "Keep me" }] });
				}
				return jsonResponse(profile);
			},
		});

		const dialog = h.doc.querySelector('[role="dialog"]')!;
		const deleteButtons = [...dialog.querySelectorAll("button")].filter((b) => b.textContent?.trim() === "Delete");
		assert.equal(deleteButtons.length, 2);

		await act(async () => {
			deleteButtons[1]!.click();
		});
		assert.equal(dialog.querySelectorAll("input").length, 1);

		await act(async () => {
			findButtonByText(dialog, "Save").click();
		});
		await flush();
		assert.deepEqual(putBody, {
			revision: 2,
			entries: [{ id: "e1", text: "Keep me" }],
		});
	});

	// plan 059 part 3: Dialog Move up and Move down reorder rows and Save PUTs the new order
	it("reorders entries with Move up and Move down and Save PUTs in the new order", async () => {
		const profile: HowILearn = {
			revision: 4,
			entries: [
				{ id: "e1", text: "First" },
				{ id: "e2", text: "Second" },
				{ id: "e3", text: "Third" },
			],
		};
		let putBody: unknown;

		const h = await mountUi(<HowILearnDialog open={true} onClose={() => {}} />, {
			fetchImpl: async (_input, init) => {
				if (init?.method === "PUT") {
					putBody = JSON.parse(String(init.body));
					return jsonResponse({ revision: 5, entries: [] });
				}
				return jsonResponse(profile);
			},
		});

		const dialog = h.doc.querySelector('[role="dialog"]')!;
		const upButtons = [...dialog.querySelectorAll("button")].filter((b) => b.textContent?.trim() === "Move up");
		const downButtons = [...dialog.querySelectorAll("button")].filter((b) => b.textContent?.trim() === "Move down");
		assert.equal(upButtons.length, 3);
		assert.equal(downButtons.length, 3);

		await act(async () => {
			downButtons[0]!.click();
		});
		const valuesAfterDown = [...dialog.querySelectorAll<HTMLInputElement>("input")].map((i) => i.value);
		assert.deepEqual(valuesAfterDown, ["Second", "First", "Third"]);

		const upButtons2 = [...dialog.querySelectorAll("button")].filter((b) => b.textContent?.trim() === "Move up");
		await act(async () => {
			upButtons2[2]!.click();
		});
		const valuesAfterUp = [...dialog.querySelectorAll<HTMLInputElement>("input")].map((i) => i.value);
		assert.deepEqual(valuesAfterUp, ["Second", "Third", "First"]);

		await act(async () => {
			findButtonByText(dialog, "Save").click();
		});
		await flush();
		assert.deepEqual(putBody, {
			revision: 4,
			entries: [
				{ id: "e2", text: "Second" },
				{ id: "e3", text: "Third" },
				{ id: "e1", text: "First" },
			],
		});
	});

	// plan 059 part 3: Dialog shows route error texts Keep each entry under 200 characters. and At most 20 entries. on 400
	it("displays 400 cap error texts from PUT without closing", async () => {
		const profile: HowILearn = { revision: 1, entries: [{ id: "e1", text: "Short" }] };
		let nextError = "Keep each entry under 200 characters.";
		let closed = 0;

		const h = await mountUi(<HowILearnDialog open={true} onClose={() => { closed++; }} />, {
			fetchImpl: async (_input, init) => {
				if (init?.method === "PUT") return jsonResponse({ error: nextError }, 400);
				return jsonResponse(profile);
			},
		});

		const dialog = h.doc.querySelector('[role="dialog"]')!;
		await act(async () => {
			findButtonByText(dialog, "Save").click();
		});
		await flush();
		assert.equal(closed, 0);
		assert.ok(dialog.textContent?.includes("Keep each entry under 200 characters."));

		nextError = "At most 20 entries.";
		await act(async () => {
			findButtonByText(dialog, "Save").click();
		});
		await flush();
		assert.equal(closed, 0);
		assert.ok(dialog.textContent?.includes("At most 20 entries."));
	});

	// plan 059 part 3: Dialog shows route error text The list changed while you were editing. Close and reopen to see the new list. on 409
	it("displays 409 conflict error text from PUT without closing", async () => {
		const profile: HowILearn = { revision: 1, entries: [{ id: "e1", text: "Short" }] };
		let closed = 0;

		const h = await mountUi(<HowILearnDialog open={true} onClose={() => { closed++; }} />, {
			fetchImpl: async (_input, init) => {
				if (init?.method === "PUT") {
					return jsonResponse({ error: "The list changed while you were editing. Close and reopen to see the new list." }, 409);
				}
				return jsonResponse(profile);
			},
		});

		const dialog = h.doc.querySelector('[role="dialog"]')!;
		await act(async () => {
			findButtonByText(dialog, "Save").click();
		});
		await flush();
		assert.equal(closed, 0);
		assert.ok(
			dialog.textContent?.includes("The list changed while you were editing. Close and reopen to see the new list."),
		);
	});

	// plan 059 part 3: Dialog re-reads when how-i-learn-changed arrives while there are no unsaved edits, and preserves unsaved edits otherwise
	it("re-reads on how-i-learn-changed only when there are no unsaved edits", async () => {
		let profile: HowILearn = { revision: 1, entries: [{ id: "e1", text: "Initial" }] };

		const h = await mountUi(<HowILearnDialog open={true} onClose={() => {}} />, {
			fetchImpl: async () => jsonResponse(profile),
		});

		const dialog = h.doc.querySelector('[role="dialog"]')!;
		assert.equal(dialog.querySelector<HTMLInputElement>("input")!.value, "Initial");

		profile = { revision: 2, entries: [{ id: "e1", text: "Server updated" }] };
		h.emitEvent("how-i-learn-changed", {});
		await flush();
		assert.equal(dialog.querySelector<HTMLInputElement>("input")!.value, "Server updated");

		await act(async () => {
			setInputValue(h.win, dialog.querySelector<HTMLInputElement>("input")!, "Local unsaved edit");
		});
		profile = { revision: 3, entries: [{ id: "e1", text: "Should not overwrite" }] };
		h.emitEvent("how-i-learn-changed", {});
		await flush();
		assert.equal(dialog.querySelector<HTMLInputElement>("input")!.value, "Local unsaved edit");
	});
});

describe("how_i_learn chat card", () => {
	function makePart(details: unknown, state = "output-available", isError = false): LhViewPart {
		return {
			type: "tool-how_i_learn",
			toolCallId: "call-1",
			state,
			output: details,
			result: {
				content: [{ type: "text", text: isError ? "Error" : "ok" }],
				details: details as NonNullable<LhViewPart["result"]>["details"],
				isError,
			},
		};
	}

	// plan 059 part 3: Chat card for how_i_learn add shows How I learn: added “{text}” with Edit button
	it("renders add note text and Edit button for how_i_learn add result", async () => {
		const part = makePart({ action: "add", id: "e1", text: "Give a worked example first" });
		const h = await mountUi(<ToolPartRenderer part={part} />, {
			withPlugins: true,
			fetchImpl: async () => jsonResponse({ revision: 1, entries: [] }),
		});

		assert.ok(h.container.textContent?.includes("How I learn: added “Give a worked example first”"));
		findButtonByText(h.container, "Edit");
	});

	// plan 059 part 3: Chat card for how_i_learn change shows How I learn: changed “{previous}” → “{text}” with Edit button
	it("renders change note text and Edit button for how_i_learn change result", async () => {
		const part = makePart({ action: "change", id: "e1", previous: "Short quizzes", text: "One question at a time" });
		const h = await mountUi(<ToolPartRenderer part={part} />, {
			withPlugins: true,
			fetchImpl: async () => jsonResponse({ revision: 1, entries: [] }),
		});

		assert.ok(h.container.textContent?.includes("How I learn: changed “Short quizzes” → “One question at a time”"));
		findButtonByText(h.container, "Edit");
	});

	// plan 059 part 3: Chat card for how_i_learn remove shows How I learn: removed “{previous}” with Edit button
	it("renders remove note text and Edit button for how_i_learn remove result", async () => {
		const part = makePart({ action: "remove", id: "e1", previous: "Skip proofs" });
		const h = await mountUi(<ToolPartRenderer part={part} />, {
			withPlugins: true,
			fetchImpl: async () => jsonResponse({ revision: 1, entries: [] }),
		});

		assert.ok(h.container.textContent?.includes("How I learn: removed “Skip proofs”"));
		findButtonByText(h.container, "Edit");
	});

	// plan 059 part 3: Chat card Edit button opens the How I learn dialog
	it("clicking Edit on the chat card opens the How I learn dialog", async () => {
		const part = makePart({ action: "add", id: "e1", text: "Give a worked example first" });
		const h = await mountUi(<ToolPartRenderer part={part} />, {
			withPlugins: true,
			fetchImpl: async () => jsonResponse({ revision: 1, entries: [{ id: "e1", text: "Give a worked example first" }] }),
		});

		await act(async () => {
			findButtonByText(h.container, "Edit").click();
		});
		await flush();

		const dialog = h.doc.querySelector('[role="dialog"]');
		assert.ok(dialog, "Expected How I learn dialog to open");
		assert.ok(dialog.textContent?.includes("How I learn"));
	});

	// plan 059 part 3: An error result for how_i_learn shows nothing beyond the generic fallback
	it("error result shows nothing beyond the generic fallback", async () => {
		const part = makePart(null, "output-error", true);
		const h = await mountUi(<ToolPartRenderer part={part} />, {
			withPlugins: true,
			fetchImpl: async () => jsonResponse({ revision: 1, entries: [] }),
		});

		const text = h.container.textContent ?? "";
		assert.equal(text.includes("How I learn:"), false);
		assert.equal([...h.container.querySelectorAll("button")].some((b) => b.textContent?.trim() === "Edit"), false);
	});
});
