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

describe("reading-position burst stop (plan 032 part 1)", () => {
	let harness: ReturnType<typeof createReadingHarness>;

	beforeEach(() => {
		harness = createReadingHarness();
	});

	afterEach(async () => {
		await harness.cleanup();
	});

	// plan 032 part 1: whole answer appears in one update, turnRunning turns false in the next frame while follow is still moving; stop fires when row reaches top + 16 px
	it("keeps the stop armed past turnRunning=false and stops when the moving follow reaches top + 16 px", async () => {
		await harness.render(true, [userMsg("u1")]);

		harness.rowOffsets.set("a1", 400);
		harness.scrollTop = 200; // still moving toward bottom (700); row top is 200 px below scroller top
		await harness.render(true, [userMsg("u1"), assistantMsg("a1")]);

		harness.scrollTop = 300; // row top is 100 px below scroller top
		await harness.render(false, [userMsg("u1"), assistantMsg("a1")]);
		await harness.flushFrame();
		assert.equal(harness.stopScrollCalls, 0);
		assert.equal(harness.landCalls.length, 0);

		harness.scrollTop = 384; // row top is 16 px below scroller top
		await harness.flushFrame();
		assert.equal(harness.stopScrollCalls, 1);
		assert.equal(harness.landCalls.length, 0);
		assert.equal(harness.restEvents, 1);
		assert.equal(harness.scrollTop, 384);
	});

	// plan 032 part 1: live row (local id) is replaced by record copy (server id) before reaching stop point; stop fires on record copy
	it("moves the stop to the server record copy after an id swap", async () => {
		await harness.render(true, [userMsg("u1")]);

		harness.rowOffsets.set("local_1", 400);
		harness.scrollTop = 200;
		await harness.render(true, [userMsg("u1"), assistantMsg("local_1")]);
		await harness.flushFrame();
		assert.equal(harness.stopScrollCalls, 0);

		harness.rowOffsets.delete("local_1");
		harness.rowOffsets.set("server_1", 400);
		await harness.render(false, [userMsg("u1"), assistantMsg("server_1")]);

		harness.scrollTop = 384;
		await harness.flushFrame();
		assert.equal(harness.stopScrollCalls, 1);
		assert.equal(harness.restEvents, 1);
		assert.equal(harness.queriedRowIds.at(-1), "server_1");
	});

	// plan 032 part 1: overshoot in one frame (row jumps to 400 px above scroller top) puts the view back so the row sits 16 px below top
	it("lands back on the answer start when the follow overshoots more than 16 px past top + 16 px", async () => {
		await harness.render(true, [userMsg("u1")]);

		harness.rowOffsets.set("a1", 400);
		harness.scrollTop = 200;
		await harness.render(true, [userMsg("u1"), assistantMsg("a1")]);
		await harness.flushFrame();
		assert.equal(harness.landCalls.length, 0);

		harness.scrollTop = 800; // row top is 400 px above scroller top
		await harness.render(false, [userMsg("u1"), assistantMsg("a1")]);
		await harness.flushFrame();

		assert.deepEqual(harness.landCalls, ["a1"]);
		assert.equal(harness.restEvents, 1);
		assert.equal(harness.scroller.getBoundingClientRect().top + 16, 116);
		assert.equal(harness.scrollTop, 384);
	});

	// plan 032 part 1: learner scroll (isAtBottom false) after turn end and before stop disarms with no stop and no scroll
	it("disarms with no stop and no scroll when the learner scrolls after turn end", async () => {
		await harness.render(true, [userMsg("u1")]);

		harness.rowOffsets.set("a1", 400);
		harness.scrollTop = 200;
		await harness.render(true, [userMsg("u1"), assistantMsg("a1")]);
		await harness.render(false, [userMsg("u1"), assistantMsg("a1")]);

		harness.scrollContext.isAtBottom = false;
		harness.scrollTop = 384;
		await harness.flushFrame();

		assert.equal(harness.stopScrollCalls, 0);
		assert.equal(harness.landCalls.length, 0);
		assert.equal(harness.restEvents, 0);

		// the stop stays disarmed once the follow is back at the bottom
		harness.scrollContext.isAtBottom = true;
		harness.scrollTop = 390;
		await harness.flushFrame();
		assert.equal(harness.stopScrollCalls, 0);
		assert.equal(harness.landCalls.length, 0);
		assert.equal(harness.restEvents, 0);
	});

	// plan 032 part 1: an overshoot of no more than 16 px calls stopScroll() as today
	it("calls stopScroll, not landOnAnswerStart, for an overshoot of 16 px or less", async () => {
		await harness.render(true, [userMsg("u1")]);

		harness.rowOffsets.set("a1", 400);
		harness.scrollTop = 200;
		await harness.render(true, [userMsg("u1"), assistantMsg("a1")]);
		await harness.render(false, [userMsg("u1"), assistantMsg("a1")]);

		harness.scrollTop = 395; // row top is 5 px below scroller top, 11 px above top + 16 px
		await harness.flushFrame();
		assert.equal(harness.stopScrollCalls, 1);
		assert.deepEqual(harness.landCalls, []);
	});

	// plan 032 part 1: a new turn arms a fresh stop that replaces the old one
	it("replaces a still-armed stop when a new turn starts", async () => {
		harness.scrollHeight = 2000;
		await harness.render(true, [userMsg("u1")]);
		harness.rowOffsets.set("a1", 400);
		harness.scrollTop = 200;
		await harness.render(true, [userMsg("u1"), assistantMsg("a1")]);
		await harness.render(false, [userMsg("u1"), assistantMsg("a1")]);

		await harness.render(true, [userMsg("u1"), assistantMsg("a1"), userMsg("u2")]);
		harness.rowOffsets.set("a2", 900);
		harness.scrollTop = 700; // a1 is 200 px above the top (old stop would land); a2 is 300 px below
		await harness.render(true, [userMsg("u1"), assistantMsg("a1"), userMsg("u2"), assistantMsg("a2")]);
		await harness.flushFrame();
		assert.equal(harness.stopScrollCalls, 0);
		assert.deepEqual(harness.landCalls, []);

		harness.scrollTop = 884; // a2 top is 16 px below scroller top
		await harness.flushFrame();
		assert.equal(harness.stopScrollCalls, 1);
		assert.deepEqual(harness.landCalls, []);
		assert.equal(harness.queriedRowIds.at(-1), "a2");
	});

	// plan 032 part 1: the stop row is the first assistant message not in the turn's known set
	it("targets the first new assistant message, ignoring known ones", async () => {
		harness.scrollHeight = 2000;
		await harness.render(true, [userMsg("u1"), assistantMsg("a0"), userMsg("u2")]);

		harness.rowOffsets.set("a0", 100);
		harness.rowOffsets.set("a1", 500);
		harness.rowOffsets.set("a2", 800);
		harness.scrollTop = 300; // a0 is 100 px above the top; a1 is 300 px below
		await harness.render(true, [userMsg("u1"), assistantMsg("a0"), userMsg("u2"), assistantMsg("a1"), assistantMsg("a2")]);
		await harness.flushFrame();
		assert.equal(harness.stopScrollCalls, 0);
		assert.deepEqual(harness.landCalls, []);

		harness.scrollTop = 484; // a1 top is 16 px below scroller top
		await harness.flushFrame();
		assert.equal(harness.stopScrollCalls, 1);
		assert.deepEqual(harness.landCalls, []);
		assert.equal(harness.queriedRowIds.at(-1), "a1");
	});

	// plan 032 part 1: short answer rests at the bottom without reaching stop point, and disarms so a later record change does not move the view
	it("disarms on a short answer resting at the bottom so a later record change does not move the view", async () => {
		harness.scrollHeight = 500;
		await harness.render(true, [userMsg("u1")]);

		harness.rowOffsets.set("a1", 200);
		harness.scrollTop = 0; // scrollTop + clientHeight (500) === scrollHeight (500), row top is 200 px below scroller top
		await harness.render(true, [userMsg("u1"), assistantMsg("a1")]);
		await harness.render(false, [userMsg("u1"), assistantMsg("a1")]);

		await harness.flushFrame();
		assert.equal(harness.stopScrollCalls, 0);
		assert.equal(harness.landCalls.length, 0);
		assert.equal(harness.restEvents, 0);

		// A later record change when the row would now satisfy <= 16 px must not fire because the stop disarmed.
		harness.rowOffsets.set("a1", 10);
		await harness.render(false, [userMsg("u1"), assistantMsg("a1"), assistantMsg("a2")]);
		await harness.flushFrame();
		assert.equal(harness.stopScrollCalls, 0);
		assert.equal(harness.landCalls.length, 0);
		assert.equal(harness.restEvents, 0);
	});

	// plan 032 part 1: nothing moves when the learner was not at the bottom at turn start
	it("does not arm when the learner was not at the bottom at turn start", async () => {
		harness.scrollContext.isAtBottom = false;
		await harness.render(true, [userMsg("u1")]);

		harness.rowOffsets.set("a1", 400);
		harness.scrollContext.isAtBottom = true;
		harness.scrollTop = 384;
		await harness.render(true, [userMsg("u1"), assistantMsg("a1")]);
		await harness.flushFrame();

		assert.equal(harness.stopScrollCalls, 0);
		assert.equal(harness.landCalls.length, 0);
		assert.equal(harness.restEvents, 0);
	});
});
