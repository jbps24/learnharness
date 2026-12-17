import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { createRoot, type Root } from "react-dom/client";
import { useTurnStop, type TurnStopOptions, type TurnStopScrollContext } from "../components/reading-position.ts";
import type { LhMessage } from "../src/core/native-messages.ts";

(globalThis as Record<string, unknown>).React = React;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const userMsg = (id: string): LhMessage =>
	({ id, role: "user", content: "Question", timestamp: 1 }) as never;

const assistantMsg = (id: string): LhMessage =>
	({ id, role: "assistant", content: [{ type: "text", text: "Answer" }], timestamp: 2 }) as never;

function Harness(props: TurnStopOptions) {
	useTurnStop(props);
	return null;
}

function createReadingHarness() {
	const dom = parseHTML("<!doctype html><html><body><div id=\"root\"></div></body></html>");
	(globalThis as Record<string, unknown>).window = dom.window;
	(globalThis as Record<string, unknown>).document = dom.document;
	(globalThis as Record<string, unknown>).Node = dom.window.Node;
	(globalThis as Record<string, unknown>).Element = dom.window.Element;
	(globalThis as Record<string, unknown>).HTMLElement = dom.window.HTMLElement;
	(globalThis as Record<string, unknown>).CustomEvent = dom.window.CustomEvent;

	const frameQueue = new Map<number, FrameRequestCallback>();
	let nextFrameId = 1;
	const raf = (cb: FrameRequestCallback): number => {
		const id = nextFrameId++;
		frameQueue.set(id, cb);
		return id;
	};
	const caf = (id: number): void => {
		frameQueue.delete(id);
	};
	globalThis.requestAnimationFrame = raf;
	globalThis.cancelAnimationFrame = caf;
	(dom.window as unknown as Record<string, unknown>).requestAnimationFrame = raf;
	(dom.window as unknown as Record<string, unknown>).cancelAnimationFrame = caf;

	const scrollerTop = 100;
	let scrollTop = 0;
	let scrollHeight = 1200;
	const clientHeight = 500;
	const rowOffsets = new Map<string, number>();
	const rowElements = new Map<string, HTMLElement>();

	const scroller = dom.document.createElement("div");
	Object.defineProperties(scroller, {
		scrollTop: {
			get: () => scrollTop,
			set: (value: number) => { scrollTop = value; },
		},
		scrollHeight: {
			get: () => scrollHeight,
		},
		clientHeight: {
			get: () => clientHeight,
		},
	});
	scroller.getBoundingClientRect = () =>
		({ top: scrollerTop, bottom: scrollerTop + clientHeight, left: 0, right: 800, width: 800, height: clientHeight, x: 0, y: scrollerTop, toJSON() {} }) as DOMRect;
	scroller.scrollTo = ((opts?: ScrollToOptions | number) => {
		if (typeof opts === "object" && opts !== null && typeof opts.top === "number") {
			scrollTop = opts.top;
		}
	}) as typeof scroller.scrollTo;

	const getRowElement = (id: string): HTMLElement | null => {
		const offsetTop = rowOffsets.get(id);
		if (offsetTop === undefined) return null;
		let el = rowElements.get(id);
		if (!el) {
			el = dom.document.createElement("div");
			el.getBoundingClientRect = () => {
				const top = scrollerTop + (rowOffsets.get(id) ?? 0) - scrollTop;
				return { top, bottom: top + 100, left: 0, right: 800, width: 800, height: 100, x: 0, y: top, toJSON() {} } as DOMRect;
			};
			rowElements.set(id, el);
		}
		return el;
	};

	let stopScrollCalls = 0;
	const landCalls: string[] = [];
	const queriedRowIds: string[] = [];
	let restEvents = 0;
	dom.window.addEventListener("lh:reading-position-rest", () => {
		restEvents++;
	});

	const scrollContext: TurnStopScrollContext = {
		scrollRef: { current: scroller },
		isAtBottom: true,
		stopScroll: () => { stopScrollCalls++; },
	};
	const scrollContextRef = { current: scrollContext as TurnStopScrollContext | null };

	const answerRowOf = (messageId: string): HTMLElement | null => {
		queriedRowIds.push(messageId);
		return getRowElement(messageId);
	};
	const landOnAnswerStart = (messageId: string): boolean => {
		landCalls.push(messageId);
		const row = getRowElement(messageId);
		if (!row) return false;
		scrollContext.stopScroll();
		scrollTop = scrollTop + row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 16;
		dom.window.dispatchEvent(new dom.window.CustomEvent("lh:reading-position-rest"));
		return true;
	};

	const container = dom.document.getElementById("root")!;
	const root: Root = createRoot(container);

	const render = async (turnRunning: boolean, nativeMessages: readonly LhMessage[]) => {
		await act(async () => {
			root.render(
				<Harness
					turnRunning={turnRunning}
					nativeMessages={nativeMessages}
					scrollContextRef={scrollContextRef}
					answerRowOf={answerRowOf}
					landOnAnswerStart={landOnAnswerStart}
				/>,
			);
		});
	};

	const flushFrame = async () => {
		const pending = Array.from(frameQueue.entries());
		frameQueue.clear();
		await act(async () => {
			for (const [, cb] of pending) cb(16);
		});
	};

	const cleanup = async () => {
		await act(async () => {
			root.unmount();
		});
	};

	return {
		scroller,
		scrollContext,
		rowOffsets,
		get scrollTop() { return scrollTop; },
		set scrollTop(value: number) { scrollTop = value; },
		get scrollHeight() { return scrollHeight; },
		set scrollHeight(value: number) { scrollHeight = value; },
		get stopScrollCalls() { return stopScrollCalls; },
		get landCalls() { return landCalls; },
		get queriedRowIds() { return queriedRowIds; },
		get restEvents() { return restEvents; },
		get pendingFrames() { return frameQueue.size; },
		render,
		flushFrame,
		cleanup,
	};
}

describe("reading-position stay-put and burst arm (plan 061 part 2)", () => {
	let harness: ReturnType<typeof createReadingHarness>;

	beforeEach(() => {
		harness = createReadingHarness();
	});

	afterEach(async () => {
		await harness.cleanup();
	});

	// plan 061 part 2: useTurnStop calls stopScroll at turn start and stays armed past turnRunning=false until the answer row is drawn, then calls landOnAnswerStart once
	it("stops scroll at turn start and moves to the answer's first row even after turnRunning turns false", async () => {
		await harness.render(true, [userMsg("u1")]);
		assert.equal(harness.stopScrollCalls, 1);
		assert.deepEqual(harness.landCalls, []);

		// Answer message arrives, then turnRunning turns false before its row is drawn.
		await harness.render(true, [userMsg("u1"), assistantMsg("a1")]);
		await harness.render(false, [userMsg("u1"), assistantMsg("a1")]);
		await harness.flushFrame();
		assert.deepEqual(harness.landCalls, []);

		// Once the row is drawn, it triggers one move to top + 16 px and disarms.
		harness.rowOffsets.set("a1", 400);
		await harness.flushFrame();
		assert.deepEqual(harness.landCalls, ["a1"]);
		assert.equal(harness.restEvents, 1);
		assert.equal(harness.scrollTop, 384);

		// Disarmed: later updates do not move again.
		await harness.render(false, [userMsg("u1"), assistantMsg("a1"), assistantMsg("a2")]);
		await harness.flushFrame();
		assert.deepEqual(harness.landCalls, ["a1"]);
	});

	// plan 061 part 2: the first new assistant message is re-found on every record change so the server copy replaces a local id before the row is drawn
	it("re-finds the first new assistant message across a local-to-server id swap before the row is drawn", async () => {
		await harness.render(true, [userMsg("u1")]);

		await harness.render(true, [userMsg("u1"), assistantMsg("local_1")]);
		await harness.flushFrame();
		assert.deepEqual(harness.landCalls, []);

		harness.rowOffsets.set("server_1", 400);
		await harness.render(false, [userMsg("u1"), assistantMsg("server_1")]);
		await harness.flushFrame();

		assert.deepEqual(harness.landCalls, ["server_1"]);
		assert.equal(harness.restEvents, 1);
		assert.equal(harness.queriedRowIds.at(-1), "server_1");
	});

	// plan 061 part 2: once landOnAnswerStart fires and disarms, a subsequent record id swap does not move the view again
	it("does not move a second time on a record id swap after already moving on the local row", async () => {
		await harness.render(true, [userMsg("u1")]);

		harness.rowOffsets.set("local_1", 400);
		await harness.render(true, [userMsg("u1"), assistantMsg("local_1")]);
		await harness.flushFrame();
		assert.deepEqual(harness.landCalls, ["local_1"]);
		assert.equal(harness.restEvents, 1);

		harness.rowOffsets.delete("local_1");
		harness.rowOffsets.set("server_1", 400);
		await harness.render(false, [userMsg("u1"), assistantMsg("server_1")]);
		await harness.flushFrame();

		assert.deepEqual(harness.landCalls, ["local_1"]);
		assert.equal(harness.restEvents, 1);
	});

	// plan 061 part 2: the move happens always, also when the learner scrolled during the wait (isAtBottom=false)
	it("still moves to the answer when the learner scrolled during the wait (isAtBottom false)", async () => {
		await harness.render(true, [userMsg("u1")]);

		harness.scrollContext.isAtBottom = false;
		harness.scrollTop = 50;
		harness.rowOffsets.set("a1", 400);
		await harness.render(false, [userMsg("u1"), assistantMsg("a1")]);
		await harness.flushFrame();

		assert.deepEqual(harness.landCalls, ["a1"]);
		assert.equal(harness.restEvents, 1);
		assert.equal(harness.scrollTop, 384);
	});

	// plan 061 part 2: a new turn replaces a still-armed one and arms with the assistant ids present at that moment
	it("replaces a still-armed turn when a new turn starts", async () => {
		harness.scrollHeight = 2000;
		await harness.render(true, [userMsg("u1")]);
		await harness.render(true, [userMsg("u1"), assistantMsg("a1")]);
		await harness.render(false, [userMsg("u1"), assistantMsg("a1")]);

		await harness.render(true, [userMsg("u1"), assistantMsg("a1"), userMsg("u2")]);
		harness.rowOffsets.set("a1", 400);
		harness.rowOffsets.set("a2", 900);
		await harness.render(true, [userMsg("u1"), assistantMsg("a1"), userMsg("u2"), assistantMsg("a2")]);
		await harness.flushFrame();

		assert.deepEqual(harness.landCalls, ["a2"]);
		assert.equal(harness.queriedRowIds.at(-1), "a2");
		assert.equal(harness.scrollTop, 884);
	});

	// plan 061 part 2: targets the first assistant message not in the turn's armed set
	it("targets the first new assistant message, ignoring known ones", async () => {
		harness.scrollHeight = 2000;
		await harness.render(true, [userMsg("u1"), assistantMsg("a0"), userMsg("u2")]);

		harness.rowOffsets.set("a0", 100);
		harness.rowOffsets.set("a1", 500);
		harness.rowOffsets.set("a2", 800);
		await harness.render(true, [userMsg("u1"), assistantMsg("a0"), userMsg("u2"), assistantMsg("a1"), assistantMsg("a2")]);
		await harness.flushFrame();

		assert.deepEqual(harness.landCalls, ["a1"]);
		assert.equal(harness.queriedRowIds.at(-1), "a1");
		assert.equal(harness.scrollTop, 484);
	});

	// plan 061 part 2: useTurnStop arms and calls stopScroll at turn start whether or not the view is at the bottom
	it("arms and moves even when the learner was not at the bottom at turn start", async () => {
		harness.scrollContext.isAtBottom = false;
		harness.scrollTop = 50;
		await harness.render(true, [userMsg("u1")]);
		assert.equal(harness.stopScrollCalls, 1);

		harness.rowOffsets.set("a1", 400);
		await harness.render(true, [userMsg("u1"), assistantMsg("a1")]);
		await harness.flushFrame();

		assert.deepEqual(harness.landCalls, ["a1"]);
		assert.equal(harness.restEvents, 1);
		assert.equal(harness.scrollTop, 384);
	});

	// plan 061 part 2: stops polling after MAX_POLL_FRAMES when no new assistant message has a drawn row, and re-arms on a later message
	it("stops polling after 30 frames when no row is drawn", async () => {
		await harness.render(true, [userMsg("u1")]);
		await harness.render(true, [userMsg("u1"), assistantMsg("a1")]);

		for (let i = 0; i < 29; i++) await harness.flushFrame();
		assert.equal(harness.pendingFrames, 1);
		await harness.flushFrame();
		assert.equal(harness.pendingFrames, 0);
		assert.deepEqual(harness.landCalls, []);

		// Still armed: a later visible assistant message re-starts polling and lands once drawn.
		harness.rowOffsets.set("a2", 400);
		await harness.render(false, [userMsg("u1"), assistantMsg("a1"), assistantMsg("a2")]);
		await harness.flushFrame();
		assert.deepEqual(harness.landCalls, ["a2"]);
		assert.equal(harness.scrollTop, 384);
	});

	// plan 061 part 2: when the first new assistant message has no drawn row and a later one does, landOnAnswerStart fires on the later one
	it("fires landOnAnswerStart on a later new assistant message when the first has no drawn row", async () => {
		await harness.render(true, [userMsg("u1")]);
		harness.rowOffsets.set("a2", 450);
		await harness.render(true, [userMsg("u1"), assistantMsg("a1"), assistantMsg("a2")]);
		await harness.flushFrame();

		assert.deepEqual(harness.landCalls, ["a2"]);
		assert.equal(harness.restEvents, 1);
		assert.equal(harness.scrollTop, 434);
	});
});
