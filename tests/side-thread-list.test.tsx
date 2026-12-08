import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import type { SideChatThread } from "../src/core/index.ts";
import { SideThreadBody } from "../components/side-thread.tsx";
import { SideThreadPanel } from "../components/side-thread.tsx";
import { SideThreadList } from "../components/side-thread-list.tsx";
import type { SideThreadState } from "../components/use-side-thread.ts";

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

function makeThread(
	id: string,
	segmentId: string,
	messages: SideChatThread["messages"],
): SideChatThread {
	return {
		id,
		anchor: { messageId: segmentId, partId: `${segmentId}-t0`, blockIndex: 0, blockText: "Step" },
		open: false,
		createdAt: "2026-12-08T00:00:00Z",
		messages,
	};
}

let container: HTMLElement | null = null;
let root: Root | null = null;

async function mount(node: React.ReactNode) {
	if (!container) {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
	}
	await act(async () => {
		root!.render(node);
	});
}

afterEach(async () => {
	if (root) {
		await act(async () => {
			root!.unmount();
		});
		root = null;
	}
	container?.remove();
	container = null;
});

describe("SideThreadList", () => {
	// plan 052 part 2: orders threads with messages newest message first, showing first learner message on one line
	it("orders threads newest message first and labels each row with the first learner message", () => {
		const threads: SideChatThread[] = [
			makeThread("t_old", "seg1", [
				{ id: "m1", role: "user", text: "Older question", at: "2026-12-08T10:00:00Z" },
				{ id: "m2", role: "assistant", text: "Older reply", at: "2026-12-08T10:01:00Z" },
			]),
			makeThread("t_new", "seg2", [
				{ id: "m3", role: "user", text: "First learner question", at: "2026-12-08T09:00:00Z" },
				{ id: "m5", role: "user", text: "Later follow-up", at: "2026-12-08T09:30:00Z" },
				{ id: "m4", role: "assistant", text: "Newest reply", at: "2026-12-08T12:00:00Z" },
			]),
		];
		const doc = parseHTML(
			`<html><body>${renderToStaticMarkup(
				<SideThreadList threads={threads} validSegmentIds={new Set(["seg1", "seg2"])} onSelect={() => {}} />,
			)}</body></html>`,
		).document;

		const rows = Array.from(doc.querySelectorAll("button"));
		assert.deepEqual(
			rows.map((r) => r.textContent?.trim()),
			["First learner question", "Older question"],
		);
	});

	// plan 052 part 2: marks the row for the currently open conversation
	it("marks the currently open conversation row", () => {
		const threads = [
			makeThread("t1", "seg1", [{ id: "m1", role: "user", text: "First", at: "2026-12-08T10:00:00Z" }]),
			makeThread("t2", "seg2", [{ id: "m2", role: "user", text: "Second", at: "2026-12-08T11:00:00Z" }]),
		];
		const doc = parseHTML(
			`<html><body>${renderToStaticMarkup(
				<SideThreadList threads={threads} validSegmentIds={new Set(["seg1", "seg2"])} currentThreadId="t1" onSelect={() => {}} />,
			)}</body></html>`,
		).document;

		const rows = Array.from(doc.querySelectorAll("button"));
		assert.equal(rows[0]!.getAttribute("aria-current"), null);
		assert.equal(rows[1]!.getAttribute("aria-current"), "true");
	});

	// plan 052 part 2: clicking a row opens that conversation
	it("calls onSelect with the clicked thread", async () => {
		const t1 = makeThread("t1", "seg1", [{ id: "m1", role: "user", text: "Click me", at: "2026-12-08T10:00:00Z" }]);
		const selected: SideChatThread[] = [];
		await mount(
			<SideThreadList threads={[t1]} validSegmentIds={new Set(["seg1"])} onSelect={(t) => selected.push(t)} />,
		);

		const row = document.querySelector("button");
		assert.ok(row);
		await act(async () => {
			row.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true }));
		});
		assert.deepEqual(selected, [t1]);
	});

	// plan 052 part 2: leaves out threads with no messages or whose anchor is no longer a lesson step
	it("leaves out threads with no messages or invalid lesson-step anchors", () => {
		const threads = [
			makeThread("t_empty", "seg1", []),
			makeThread("t_stale", "deleted_seg", [{ id: "m1", role: "user", text: "Stale anchor", at: "2026-12-08T12:00:00Z" }]),
			makeThread("t_valid", "seg1", [{ id: "m2", role: "user", text: "Valid thread", at: "2026-12-08T11:00:00Z" }]),
		];
		const doc = parseHTML(
			`<html><body>${renderToStaticMarkup(
				<SideThreadList threads={threads} validSegmentIds={new Set(["seg1"])} onSelect={() => {}} />,
			)}</body></html>`,
		).document;

		const rows = Array.from(doc.querySelectorAll("button"));
		assert.deepEqual(rows.map((r) => r.textContent?.trim()), ["Valid thread"]);
	});

	// plan 052 part 2: no threads -> "No side conversations yet."
	it("renders empty state text when no threads qualify", () => {
		const doc = parseHTML(
			`<html><body>${renderToStaticMarkup(
				<SideThreadList threads={[]} validSegmentIds={new Set(["seg1"])} onSelect={() => {}} />,
			)}</body></html>`,
		).document;

		assert.match(doc.body.textContent!, /No side conversations yet\./);
	});

	// plan 052 part 2: list button in SideThreadBody header (docked only), label All side conversations, toggles list and goes back
	it("shows All side conversations button only when docked and toggles between conversation and list", async () => {
		const state: SideThreadState = {
			threadId: "t1",
			segmentId: "seg1",
			messages: [{ id: "m1", role: "user", text: "Current question", at: "2026-12-08T10:00:00Z" }],
			answering: false,
			streamText: "",
			mode: "popover",
			anchor: { kind: "composer" },
		};
		const threads = [makeThread("t1", "seg1", state.messages)];
		const handlers = {
			onAsk: async () => true,
			onStop() {},
			onExpand() {},
			onFloat() {},
			onClose() {},
			threads,
			validSegmentIds: new Set(["seg1"]),
			onSelectThread() {},
		};

		// Floating: no list button
		await mount(<SideThreadBody state={state} {...handlers} />);
		assert.equal(document.querySelector('[aria-label="All side conversations"]'), null);

		// Docked: list button present, clicking replaces conversation with list, clicking again goes back
		await mount(<SideThreadBody state={{ ...state, mode: "panel" }} {...handlers} />);
		const listBtn = document.querySelector('[aria-label="All side conversations"]');
		assert.ok(listBtn);

		await act(async () => {
			listBtn.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true }));
		});
		assert.equal(document.querySelector('[data-testid="side-thread-input"]'), null);
		assert.ok(
			Array.from(document.querySelectorAll("button")).some((b) => b.textContent?.trim() === "Current question"),
			"list row renders when toggled open",
		);

		await act(async () => {
			listBtn.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true }));
		});
		assert.ok(document.querySelector('[data-testid="side-thread-input"]'));
	});

	// plan 052 part 2: a click on a row of the list in the body opens that conversation
	it("calls onSelectThread when a row of the opened list is clicked", async () => {
		const messages: SideChatThread["messages"] = [{ id: "m1", role: "user", text: "Current question", at: "2026-12-08T10:00:00Z" }];
		const state: SideThreadState = {
			threadId: "t1",
			segmentId: "seg1",
			messages,
			answering: false,
			streamText: "",
			mode: "panel",
			anchor: { kind: "composer" },
		};
		const t1 = makeThread("t1", "seg1", messages);
		const selected: SideChatThread[] = [];
		await mount(
			<SideThreadBody
				state={state}
				onAsk={async () => true}
				onStop={() => {}}
				onExpand={() => {}}
				onFloat={() => {}}
				onClose={() => {}}
				threads={[t1]}
				validSegmentIds={new Set(["seg1"])}
				onSelectThread={(t: SideChatThread) => selected.push(t)}
			/>,
		);
		await act(async () => {
			document
				.querySelector('[aria-label="All side conversations"]')!
				.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true }));
		});
		const row = Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Current question");
		assert.ok(row);
		await act(async () => {
			row.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true }));
		});
		assert.deepEqual(selected, [t1]);
	});

	// plan 052 part 2: equal-timestamp threads preserve original order
	it("preserves original order when threads have equal newest-message timestamps", () => {
		const threads = [
			makeThread("t_first", "seg1", [{ id: "m1", role: "user", text: "First equal", at: "2026-12-08T10:00:00Z" }]),
			makeThread("t_second", "seg2", [{ id: "m2", role: "user", text: "Second equal", at: "2026-12-08T10:00:00Z" }]),
		];
		const doc = parseHTML(
			`<html><body>${renderToStaticMarkup(
				<SideThreadList threads={threads} validSegmentIds={new Set(["seg1", "seg2"])} onSelect={() => {}} />,
			)}</body></html>`,
		).document;

		const rows = Array.from(doc.querySelectorAll("button"));
		assert.deepEqual(
			rows.map((r) => r.textContent?.trim()),
			["First equal", "Second equal"],
		);
	});

	// plan 052 part 2: choosing a conversation from the list closes the list and returns to the conversation
	it("closes the list and shows the conversation input after selecting a thread", async () => {
		const messages: SideChatThread["messages"] = [{ id: "m1", role: "user", text: "Current question", at: "2026-12-08T10:00:00Z" }];
		const state: SideThreadState = {
			threadId: "t1",
			segmentId: "seg1",
			messages,
			answering: false,
			streamText: "",
			mode: "panel",
			anchor: { kind: "composer" },
		};
		const t1 = makeThread("t1", "seg1", messages);
		await mount(
			<SideThreadBody
				state={state}
				onAsk={async () => true}
				onStop={() => {}}
				onExpand={() => {}}
				onFloat={() => {}}
				onClose={() => {}}
				threads={[t1]}
				validSegmentIds={new Set(["seg1"])}
				onSelectThread={() => {}}
			/>,
		);
		await act(async () => {
			document
				.querySelector('[aria-label="All side conversations"]')!
				.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true }));
		});
		assert.ok(document.querySelector('[data-testid="side-thread-list"]'));
		assert.equal(document.querySelector('[data-testid="side-thread-input"]'), null);

		const row = Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Current question");
		assert.ok(row);
		await act(async () => {
			row.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true }));
		});
		assert.equal(document.querySelector('[data-testid="side-thread-list"]'), null);
		assert.ok(document.querySelector('[data-testid="side-thread-input"]'));
	});

	// plan 052 part 2: SideThreadPanel defaults its accessible label to Side question
	it("defaults SideThreadPanel aria-label to Side question", () => {
		const doc = parseHTML(
			`<html><body>${renderToStaticMarkup(
				<SideThreadPanel><div>Content</div></SideThreadPanel>,
			)}</body></html>`,
		).document;

		assert.equal(doc.querySelector('[data-testid="side-thread-panel"]')?.getAttribute("aria-label"), "Side question");
	});
});
