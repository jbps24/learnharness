import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";
import { ExamNotesView } from "../components/exam-notes-view.tsx";
import { useFormulaSheetInfo } from "../components/exam-notes-view.tsx";

const dom = parseHTML("<!doctype html><html><body></body></html>");
(globalThis as Record<string, unknown>).window = dom.window;
(globalThis as Record<string, unknown>).document = dom.document;
(globalThis as Record<string, unknown>).HTMLElement = dom.window.HTMLElement;
(globalThis as Record<string, unknown>).Element = dom.window.Element;
(globalThis as Record<string, unknown>).Node = dom.window.Node;
(globalThis as Record<string, unknown>).Event = dom.window.Event;
const MouseEventCtor = dom.window.MouseEvent ?? class MouseEvent extends dom.window.Event {};
(dom.window as unknown as Record<string, unknown>).MouseEvent = MouseEventCtor;
(globalThis as Record<string, unknown>).MouseEvent = MouseEventCtor;
const selectProto = dom.window.HTMLSelectElement.prototype;
const selectValueDesc = Object.getOwnPropertyDescriptor(selectProto, "value");
Object.defineProperty(selectProto, "value", {
	configurable: true,
	get() {
		return selectValueDesc?.get?.call(this) ?? "";
	},
	set(v: string) {
		for (const opt of Array.from(this.options as Iterable<HTMLOptionElement>)) {
			opt.selected = opt.value === v;
		}
	},
});
Object.defineProperty(selectProto, "value", {
	configurable: true,
	get() {
		const own = (this as { __lhValue?: string }).__lhValue;
		if (own !== undefined) return own;
		const fromProto = selectValueDesc?.get?.call(this);
		if (fromProto) return fromProto;
		const picked = Array.from(this.options as Iterable<HTMLOptionElement>).find((opt) => opt.selected);
		return picked?.value ?? "";
	},
	set(v: string) {
		(this as { __lhValue?: string }).__lhValue = v;
		for (const opt of Array.from(this.options as Iterable<HTMLOptionElement>)) {
			opt.selected = opt.value === v;
		}
	},
});
(globalThis as Record<string, unknown>).requestAnimationFrame ??= (cb: FrameRequestCallback) => setTimeout(cb, 0) as unknown as number;
(globalThis as Record<string, unknown>).cancelAnimationFrame ??= (id: number) => clearTimeout(id);
(globalThis as Record<string, unknown>).ResizeObserver ??= class {
	observe() {}
	unobserve() {}
	disconnect() {}
};
(globalThis as Record<string, unknown>).getComputedStyle ??= () => ({ getPropertyValue: () => "" }) as unknown as CSSStyleDeclaration;

function createFakeNotifySource() {
	const handlers = new Map<string, (data: string) => void>();
	let openCb: (() => void) | null = null;
	const source: NotifySource = {
		close() {},
		onOpen(cb) {
			openCb = cb;
		},
		onEvent(name, cb) {
			handlers.set(name, cb);
		},
	};
	return {
		source,
		emit(name: string, payload: unknown) {
			handlers.get(name)?.(JSON.stringify(payload));
		},
		resync() {
			openCb?.();
		},
	};
}

let container: HTMLElement | null = null;
let root: Root | null = null;
const realFetch = globalThis.fetch;

async function flush() {
	await act(async () => {
		await new Promise((r) => setTimeout(r, 0));
	});
}

async function mountNotes(
	props: { chatId: string; fileName?: string; visible: boolean; onRender?: () => void },
	notify = createFakeNotifySource(),
) {
	if (!container) {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
	}
	await act(async () => {
		root!.render(
			<ServerEventsProvider connect={() => notify.source}>
				<ExamNotesView {...props} />
			</ServerEventsProvider>,
		);
	});
	await flush();
	return notify;
}

beforeEach(() => {
	delete (dom.window as unknown as { lh?: unknown }).lh;
});

afterEach(async () => {
	globalThis.fetch = realFetch;
	if (root) {
		await act(async () => {
			root!.unmount();
		});
		root = null;
	}
	container?.remove();
	container = null;
});

describe("ExamNotesView", () => {
	// plan 052 part 2: formulas render as math
	it("renders inline and block formulas as math", async () => {
		globalThis.fetch = (async () =>
			Response.json({
				formulaSheet: { enabled: true, fileName: "formulas.md" },
				text: "## Physics\n\nInline $E = mc^2$ and block:\n\n$$\\int_0^1 x\\,dx = \\frac{1}{2}$$",
			})) as typeof fetch;

		await mountNotes({ chatId: "c1", fileName: "formulas.md", visible: true });
		assert.ok(document.querySelector(".katex"), "expected KaTeX math rendering");
	});

	// plan 052 part 2: empty, missing, failed, and failed-request texts; failed refresh keeps existing text
	it("shows exact status texts and keeps existing text on a failed refresh", async () => {
		let nextResponse: () => Promise<Response> = async () =>
			Response.json({ formulaSheet: { enabled: true, fileName: "formulas.md" }, text: "" });
		globalThis.fetch = (async () => nextResponse()) as typeof fetch;

		const notify = await mountNotes({ chatId: "c1", fileName: "formulas.md", visible: true });
		assert.match(document.body.textContent!, /Nothing collected yet\. Answered exam tasks appear here\./);

		nextResponse = async () => Response.json({ formulaSheet: { enabled: true, fileName: "formulas.md" }, readError: "missing" });
		await act(async () => {
			notify.emit("chats-changed", {});
		});
		await flush();
		assert.match(document.body.textContent!, /File not found\. Choose it again in the chat's right-click menu\./);

		nextResponse = async () => Response.json({ formulaSheet: { enabled: true, fileName: "formulas.md" }, readError: "failed" });
		await act(async () => {
			notify.emit("chats-changed", {});
		});
		await flush();
		assert.match(document.body.textContent!, /The exam notes could not be read\./);

		// Load valid text, then fail refresh -> keeps existing text
		nextResponse = async () => Response.json({ formulaSheet: { enabled: true, fileName: "formulas.md" }, text: "## Saved\n\nKeep me." });
		await act(async () => {
			notify.emit("chats-changed", {});
		});
		await flush();
		assert.match(document.body.textContent!, /Keep me\./);

		nextResponse = async () => new Response("boom", { status: 500 });
		await act(async () => {
			notify.emit("chats-changed", {});
		});
		await flush();
		assert.match(document.body.textContent!, /Keep me\./);
	});

	// plan 052 part 2: native select Jump to topic lists ## and ### in file order (### indented) and scrolls to chosen section
	it("populates Jump to topic select in file order with indented ### and scrolls to the chosen section", async () => {
		globalThis.fetch = (async () =>
			Response.json({
				formulaSheet: { enabled: true, fileName: "formulas.md" },
				text: "## Unit 1\n\nText 1\n\n### Topic A\n\nText 2\n\n## Unit 2\n\nText 3",
			})) as typeof fetch;

		await mountNotes({ chatId: "c1", fileName: "formulas.md", visible: true });
		const select = document.querySelector<HTMLSelectElement>('select[aria-label="Jump to topic"]')!;
		assert.ok(select, "Jump to topic <select> must be rendered");

		const topicOptions = Array.from(select.options).filter((o) => o.value !== "");
		assert.deepEqual(
			topicOptions.map((o) => o.textContent?.trim()),
			["Unit 1", "Topic A", "Unit 2"],
		);
		assert.ok((topicOptions[1]!.textContent ?? "").length > "Topic A".length, "### topic should be indented");

		const scrolled: string[] = [];
		for (const el of Array.from(document.querySelectorAll("*"))) {
			(el as unknown as { scrollIntoView?: () => void }).scrollIntoView = () => {
				scrolled.push(el.textContent ?? "");
			};
		}

		select.value = topicOptions[1]!.value;
		await act(async () => {
			select.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
		});
		assert.ok(scrolled.some((t) => t.includes("Topic A")));
	});

	// plan 052 part 2: Open file calls window.lh.openFormulaFile(chatId) and is absent without it
	it("renders Open file only when window.lh.openFormulaFile exists and calls it with chatId", async () => {
		globalThis.fetch = (async () =>
			Response.json({ formulaSheet: { enabled: true, fileName: "formulas.md" }, text: "## A\n\nBody" })) as typeof fetch;

		await mountNotes({ chatId: "c1", fileName: "formulas.md", visible: true });
		const missingBtn = Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.includes("Open file"));
		assert.equal(missingBtn, undefined);

		const opened: string[] = [];
		(dom.window as unknown as { lh: { openFormulaFile: (id: string) => void } }).lh = {
			openFormulaFile: (id) => opened.push(id),
		};
		await mountNotes({ chatId: "c1", fileName: "formulas.md", visible: true });
		const openBtn = Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.includes("Open file"));
		assert.ok(openBtn);
		await act(async () => {
			openBtn.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true }));
		});
		assert.deepEqual(opened, ["c1"]);
	});

	// plan 052 part 2: chats-changed, resync, and focus refresh text; identical text causes no render; update keeps scroll position
	it("refreshes on chats-changed, resync, and window focus without re-rendering on identical text", async () => {
		let text = "## Unit 1\n\nInitial";
		let fetches = 0;
		globalThis.fetch = (async () => {
			fetches++;
			return Response.json({ formulaSheet: { enabled: true, fileName: "formulas.md" }, text });
		}) as typeof fetch;

		let renders = 0;
		const notify = await mountNotes({
			chatId: "c1",
			fileName: "formulas.md",
			visible: true,
			onRender: () => {
				renders++;
			},
		});
		const initialRenders = renders;
		assert.equal(fetches, 1);

		// Same text -> no extra render
		await act(async () => {
			notify.emit("chats-changed", {});
		});
		await flush();
		assert.equal(fetches, 2);
		assert.equal(renders, initialRenders);

		// Resync + focus also fetch
		await act(async () => {
			notify.resync();
		});
		await flush();
		assert.equal(fetches, 3);

		await act(async () => {
			dom.window.dispatchEvent(new dom.window.Event("focus"));
		});
		await flush();
		assert.equal(fetches, 4);

		// Changed text -> updates content and preserves scroll position
		const scroller = container!.querySelector<HTMLElement>("[data-notes-scroll]") ?? (container!.firstElementChild as HTMLElement);
		if (scroller) scroller.scrollTop = 120;
		text = "## Unit 1\n\nUpdated";
		await act(async () => {
			notify.emit("chats-changed", {});
		});
		await flush();
		assert.match(document.body.textContent!, /Updated/);
		if (scroller) assert.equal(scroller.scrollTop, 120);
	});

	// plan 052 part 2: nothing is read while the notes are hidden
	it("does not fetch while visible is false", async () => {
		let fetches = 0;
		globalThis.fetch = (async () => {
			fetches++;
			return Response.json({ formulaSheet: { enabled: true, fileName: "formulas.md" }, text: "## A" });
		}) as typeof fetch;

		const notify = await mountNotes({ chatId: "c1", fileName: "formulas.md", visible: false });
		await act(async () => {
			notify.emit("chats-changed", {});
			notify.resync();
			dom.window.dispatchEvent(new dom.window.Event("focus"));
		});
		await flush();
		assert.equal(fetches, 0);

		await mountNotes({ chatId: "c1", fileName: "formulas.md", visible: true }, notify);
		assert.equal(fetches, 1);
	});

	// plan 052 part 2: a late response of an older request or another session is ignored
	it("ignores stale responses from older requests or another chatId", async () => {
		const resolvers: Array<(value: Response) => void> = [];
		globalThis.fetch = (() =>
			new Promise<Response>((resolve) => {
				resolvers.push(resolve);
			})) as typeof fetch;

		const notify = await mountNotes({ chatId: "c1", fileName: "formulas.md", visible: true });
		await act(async () => {
			notify.emit("chats-changed", {});
		});
		assert.equal(resolvers.length, 2);

		// Second request resolves first with newer text
		await act(async () => {
			resolvers[1]!(Response.json({ formulaSheet: { enabled: true, fileName: "formulas.md" }, text: "## New" }));
		});
		await flush();
		assert.match(document.body.textContent!, /New/);

		// First (stale) request resolves later -> ignored
		await act(async () => {
			resolvers[0]!(Response.json({ formulaSheet: { enabled: true, fileName: "formulas.md" }, text: "## Old" }));
		});
		await flush();
		assert.match(document.body.textContent!, /New/);
		assert.doesNotMatch(document.body.textContent!, /Old/);

		// Switch chatId -> late response for previous chatId is ignored
		await mountNotes({ chatId: "c2", fileName: "other.md", visible: true }, notify);
		assert.equal(resolvers.length, 3);
		await act(async () => {
			resolvers[2]!(Response.json({ formulaSheet: { enabled: true, fileName: "other.md" }, text: "## Chat 2" }));
		});
		await flush();
		assert.match(document.body.textContent!, /Chat 2/);
	});

	// plan 052 part 2: a late response of another session is ignored
	it("ignores a late response of the previous session after switching chats", async () => {
		const resolvers: Array<(value: Response) => void> = [];
		globalThis.fetch = (() =>
			new Promise<Response>((resolve) => {
				resolvers.push(resolve);
			})) as typeof fetch;

		const notify = await mountNotes({ chatId: "c1", fileName: "one.md", visible: true });
		assert.equal(resolvers.length, 1);
		await mountNotes({ chatId: "c2", fileName: "two.md", visible: true }, notify);
		assert.equal(resolvers.length, 2);

		await act(async () => {
			resolvers[1]!(Response.json({ formulaSheet: { enabled: true, fileName: "two.md" }, text: "## Chat 2" }));
		});
		await flush();
		await act(async () => {
			resolvers[0]!(Response.json({ formulaSheet: { enabled: true, fileName: "one.md" }, text: "## Chat 1 late" }));
		});
		await flush();
		assert.match(document.body.textContent!, /Chat 2/);
		assert.doesNotMatch(document.body.textContent!, /Chat 1 late/);
	});

	// plan 052 part 2: header shows the file name; text is read with ?text=1 for this chat
	it("shows the file name and requests the text of the chat", async () => {
		const urls: string[] = [];
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			urls.push(String(input));
			return Response.json({ formulaSheet: { enabled: true, fileName: "formulas.md" }, text: "## A\n\nBody" });
		}) as typeof fetch;

		await mountNotes({ chatId: "c1", fileName: "formulas.md", visible: true });
		assert.match(document.body.textContent!, /formulas\.md/);
		assert.ok(urls.length >= 1);
		assert.ok(urls.every((u) => u.endsWith("/api/chats/c1/formula-sheet?text=1")), urls.join(","));
	});

	// plan 052 part 2: sections are memoized with content-visibility: auto; a parent re-render with equal props does not render again
	it("does not render again on a parent re-render with equal props and sections use content-visibility auto", async () => {
		globalThis.fetch = (async () =>
			Response.json({ formulaSheet: { enabled: true, fileName: "formulas.md" }, text: "## A\n\nBody\n\n## B\n\nMore" })) as typeof fetch;

		const notify = createFakeNotifySource();
		const connect = () => notify.source;
		let renders = 0;
		const onRender = () => {
			renders++;
		};
		const tree = (tick: number) => (
			<ServerEventsProvider connect={connect}>
				<div data-tick={tick}>
					<ExamNotesView chatId="c1" fileName="formulas.md" visible onRender={onRender} />
				</div>
			</ServerEventsProvider>
		);
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		await act(async () => {
			root!.render(tree(1));
		});
		await flush();
		assert.ok(renders > 0);
		assert.match(container.innerHTML, /content-visibility\s*[:-]\s*auto/i);

		const before = renders;
		const sectionsBefore = Array.from(container.querySelectorAll("[data-notes-section]"));
		assert.equal(sectionsBefore.length, 2);
		await act(async () => {
			root!.render(tree(2));
		});
		await flush();
		assert.equal(renders, before);
		const sectionsAfter = Array.from(container.querySelectorAll("[data-notes-section]"));
		assert.equal(sectionsAfter.length, 2);
		assert.ok(sectionsAfter.every((el, i) => el === sectionsBefore[i]), "sections keep their elements on a parent re-render");
	});

	// plan 052 part 2: switching chatId clears previous chat's formula-sheet enablement until the new chat loads
	it("does not leak the previous chat's formulaSheet info when chatId changes before loading completes", async () => {
		const resolvers: Array<(value: Response) => void> = [];
		globalThis.fetch = (() =>
			new Promise<Response>((resolve) => {
				resolvers.push(resolve);
			})) as typeof fetch;

		const notify = createFakeNotifySource();
		const connect = () => notify.source;
		let latest: ReturnType<typeof useFormulaSheetInfo> = null;
		function Probe({ chatId }: { chatId: string }) {
			latest = useFormulaSheetInfo(chatId);
			return <div data-enabled={String(Boolean(latest?.enabled))} />;
		}

		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		await act(async () => {
			root!.render(
				<ServerEventsProvider connect={connect}>
					<Probe chatId="c1" />
				</ServerEventsProvider>,
			);
		});
		assert.equal(resolvers.length, 1);
		await act(async () => {
			resolvers[0]!(Response.json({ formulaSheet: { enabled: true, fileName: "formulas.md" } }));
		});
		await flush();
		assert.deepEqual(latest, { enabled: true, fileName: "formulas.md" });

		await act(async () => {
			root!.render(
				<ServerEventsProvider connect={connect}>
					<Probe chatId="c2" />
				</ServerEventsProvider>,
			);
		});
		assert.equal(latest, null);
		assert.equal(resolvers.length, 2);

		await act(async () => {
			resolvers[1]!(Response.json({ formulaSheet: { enabled: false, fileName: "other.md" } }));
		});
		await flush();
		assert.deepEqual(latest, { enabled: false, fileName: "other.md" });
	});
});
