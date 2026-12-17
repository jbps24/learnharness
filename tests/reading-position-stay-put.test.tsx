import assert from "node:assert/strict";
import { act } from "react";
import { afterEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { scrollSessionTarget, type SessionScrollContext } from "../components/session-navigation.tsx";
import type { LhMessage } from "../src/core/index.ts";
import {
	CLIENT_HEIGHT,
	assistantText,
	cleanup,
	flush,
	liveStream,
	mountLesson,
	turnFor,
	userMessage,
	type Lesson,
} from "./helpers/reading-position.tsx";

interface ScrollToCall {
	top: number;
	behavior?: ScrollBehavior;
}

interface StayPutRig {
	lesson: Lesson;
	scrollToCalls: ScrollToCall[];
	setDockHeight(height: number): void;
	typeInComposer(text: string): Promise<void>;
	sendComposer(): Promise<void>;
}

function createStayPutRig(opts: {
	messages: LhMessage[];
	turns?: ReturnType<typeof turnFor>[];
	initialDockHeight?: number;
	scrollTop?: number;
	place: (lesson: Lesson) => void;
}): StayPutRig {
	const scrollToCalls: ScrollToCall[] = [];
	const rowBoxes = new Map<string, { top: number; height: number }>();
	let dockHeight = opts.initialDockHeight ?? 112;

	const lesson = mountLesson({
		messages: opts.messages,
		server: {
			messages: opts.messages,
			turns: opts.turns ?? [],
			providers: [{ id: "openrouter", keyPresent: true }],
			onChatPost: (body) => {
				const input = (body as { input?: { type?: string; text?: string } }).input;
				if (input?.type === "text" && typeof input.text === "string") {
					const u = userMessage("u_sent", input.text, Date.now());
					lesson.server.messages = [...lesson.server.messages, u];
					lesson.server.turnInFlight = true;
				}
			},
		},
		scrollTop: opts.scrollTop ?? 0,
	});

	const origPlace = lesson.layout.place;
	lesson.layout.place = (id, top, height) => {
		rowBoxes.set(id, { top, height });
		origPlace(id, top, height);
	};
	opts.place(lesson);

	const scroller = lesson.layout.scroller;
	const origScrollTo = scroller.scrollTo.bind(scroller);
	(scroller as unknown as { scrollTo: (o?: ScrollToOptions | number, y?: number) => void }).scrollTo = (o, y) => {
		const top = typeof o === "number" ? (y ?? 0) : (o?.top ?? scroller.scrollTop);
		const behavior = typeof o === "object" && o !== null ? o.behavior : undefined;
		scrollToCalls.push({ top, behavior });
		(origScrollTo as (o?: ScrollToOptions | number, y?: number) => void)(o, y);
	};

	const dockSpacer = () => lesson.host.querySelector<HTMLElement>('[data-testid="dock-spacer"]');
	const dockBlock = () => lesson.host.querySelector<HTMLElement>("[data-dock-viewport]")?.parentElement?.parentElement ?? null;
	const column = lesson.host.querySelector<HTMLElement>("[data-session-find-root]");
	const content = scroller.firstElementChild as HTMLElement | null;

	const rowsBottom = () => Math.max(0, ...Array.from(rowBoxes.values(), (b) => b.top + b.height));
	const dockReservePx = () => {
		const h = dockSpacer()?.style.height ?? "";
		return Number.parseFloat(h) || 0;
	};
	const floorPx = () => {
		const minH = content?.style.minHeight ?? "";
		const m = /([\d.]+)px/.exec(minH);
		return m ? Number.parseFloat(m[1]!) : 0;
	};
	const totalScrollHeight = () => Math.max(CLIENT_HEIGHT, rowsBottom() + dockReservePx(), floorPx());

	Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: totalScrollHeight });
	if (column) {
		column.getBoundingClientRect = () =>
			({ top: 0, left: 0, right: 800, bottom: rowsBottom(), width: 800, height: rowsBottom(), x: 0, y: 0, toJSON() {} }) as DOMRect;
	}
	const blockEl = dockBlock();
	if (blockEl) {
		blockEl.getBoundingClientRect = () =>
			({ top: CLIENT_HEIGHT - dockHeight, left: 0, right: 800, bottom: CLIENT_HEIGHT, width: 800, height: dockHeight, x: 0, y: CLIENT_HEIGHT - dockHeight, toJSON() {} }) as DOMRect;
	}
	if (opts.scrollTop !== undefined) scroller.scrollTop = opts.scrollTop;

	const setDockHeight = (height: number) => {
		dockHeight = height;
		const el = dockBlock();
		if (el) {
			el.getBoundingClientRect = () =>
				({ top: CLIENT_HEIGHT - dockHeight, left: 0, right: 800, bottom: CLIENT_HEIGHT, width: 800, height: dockHeight, x: 0, y: CLIENT_HEIGHT - dockHeight, toJSON() {} }) as DOMRect;
		}
	};

	const typeInComposer = async (text: string) => {
		const input = lesson.host.querySelector<HTMLElement>('[data-testid="composer"] [data-file-path-input]');
		if (!input) throw new Error("composer input not found");
		await act(async () => {
			input.textContent = text;
			input.dispatchEvent(new window.Event("input", { bubbles: true }));
		});
	};

	const sendComposer = async () => {
		const form = lesson.host.querySelector<HTMLFormElement>('[data-testid="composer"]');
		if (!form) throw new Error("composer form not found");
		await act(async () => {
			form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
		});
	};

	return { lesson, scrollToCalls, setDockHeight, typeInComposer, sendComposer };
}

function scrollTargetRig() {
	const { document } = parseHTML("<html><body><div id='scope'><div id='main'><p id='target'>x</p></div></div></body></html>");
	const scope = document.getElementById("scope") as unknown as HTMLElement;
	const main = document.getElementById("main") as unknown as HTMLElement;
	const target = document.getElementById("target") as unknown as HTMLElement;
	const calls: ScrollToOptions[] = [];
	(main as unknown as { scrollTo: (o: ScrollToOptions) => void }).scrollTo = (o) => void calls.push(o);
	const box = (top: number) => () => ({ top, left: 0, right: 0, bottom: top, width: 0, height: 0, x: 0, y: top, toJSON() {} }) as DOMRect;
	target.getBoundingClientRect = box(100);
	main.getBoundingClientRect = box(0);
	const context = { scrollRef: { current: main }, stopScroll() {} } as unknown as SessionScrollContext;
	return { scope, target, calls, context };
}

const near = (actual: number, expected: number, slack = 5) => Math.abs(actual - expected) <= slack;
const earlier = (): LhMessage[] => [userMessage("u1", "First question", 1), assistantText("a1", "First answer", 2)];

describe("reading position stay-put and typing hold (plan 061 part 2)", () => {
	afterEach(cleanup);

	// plan 061 part 2: scrollSessionTarget keeps "instant" as the default for all other callers
	it("scrollSessionTarget scrolls instantly when no behavior is given", () => {
		const rig = scrollTargetRig();
		scrollSessionTarget(rig.target, rig.scope, rig.context);
		assert.equal(rig.calls.length, 1);
		assert.equal(rig.calls[0]!.behavior, "instant");
	});

	// plan 061 part 2: scrollSessionTarget gets the optional behavior; the answer move passes "smooth"
	it("scrollSessionTarget forwards an explicit smooth behavior to scrollTo", () => {
		const rig = scrollTargetRig();
		scrollSessionTarget(rig.target, rig.scope, rig.context, "smooth");
		assert.equal(rig.calls.length, 1);
		assert.equal(rig.calls[0]!.behavior, "smooth");
	});

	// plan 061 part 2: at the bottom, a send leaves scrollTop unchanged while the learner's row and the pending turn are added and the dock shrinks
	it("stays put at the bottom on send while learner row and pending turn appear and dock shrinks", async () => {
		const rig = createStayPutRig({
			messages: earlier(),
			turns: [turnFor("a1")],
			initialDockHeight: 200,
			scrollTop: 396,
			place: (lesson) => {
				lesson.layout.place("u1", 0, 200);
				lesson.layout.place("a1", 200, 500);
			},
		});
		await rig.lesson.layout.grew(60);
		const before = rig.lesson.layout.bottom();
		rig.lesson.layout.scroller.scrollTop = before;
		await flush(30);
		rig.scrollToCalls.length = 0;

		const stream = liveStream();
		rig.lesson.server.stream = stream;
		await rig.typeInComposer("A multi-line\nfollow-up question");
		await rig.sendComposer();
		rig.lesson.layout.place("u_sent", 700, 100);
		rig.setDockHeight(112);
		await rig.lesson.layout.grew(100);
		await flush(60);

		assert.ok(rig.lesson.host.querySelector('[data-testid="turn-working-bar"]'), "precondition: working bar is shown");
		assert.equal(rig.lesson.layout.scrollTop(), before, "scrollTop is unchanged on send even as learner row appears and dock shrinks");
		assert.equal(rig.scrollToCalls.length, 0, "no scrollTo on send");
	});

	// plan 061 part 2: when the answer's first row appears, one smooth scrollTo puts it at top + 16 px; later growth does not move the view
	it("smoothly moves to the answer's first row when it appears and ignores later growth", async () => {
		const rig = createStayPutRig({
			messages: earlier(),
			turns: [turnFor("a1")],
			scrollTop: 308,
			place: (lesson) => {
				lesson.layout.place("u1", 0, 200);
				lesson.layout.place("a1", 200, 500);
			},
		});
		await rig.lesson.layout.grew(60);

		const stream = liveStream();
		rig.lesson.server.stream = stream;
		await rig.typeInComposer("Next question");
		await rig.sendComposer();
		rig.lesson.layout.place("u_sent", 700, 100);
		await rig.lesson.layout.grew(60);
		rig.scrollToCalls.length = 0;

		stream.push({ type: "agent_start" });
		stream.push({ type: "message_start", message: assistantText("a2", "Start of the answer", 3) });
		rig.lesson.layout.place("a2", 800, 1500);
		await flush(60);
		await rig.lesson.layout.grew(100);

		assert.equal(rig.scrollToCalls.length, 1, "one scrollTo when answer's first row appears");
		assert.equal(rig.scrollToCalls[0]!.behavior, "smooth", "answer move uses smooth scroll");
		assert.ok(near(rig.lesson.layout.rowTop("a2"), 16), `answer start sits 16 px below scroller top (rowTop ${rig.lesson.layout.rowTop("a2")})`);

		rig.lesson.layout.place("a2", 800, 3000);
		await rig.lesson.layout.grew(100);
		assert.equal(rig.scrollToCalls.length, 1, "later growth does not trigger another scrollTo");
		assert.ok(near(rig.lesson.layout.rowTop("a2"), 16), "later growth does not move the view");
	});

	// plan 061 part 2: the learner scrolls during the wait and the move still happens when the answer appears
	it("still moves to the answer's first row when the learner scrolled during the wait", async () => {
		const rig = createStayPutRig({
			messages: earlier(),
			turns: [turnFor("a1")],
			scrollTop: 308,
			place: (lesson) => {
				lesson.layout.place("u1", 0, 200);
				lesson.layout.place("a1", 200, 500);
			},
		});
		await rig.lesson.layout.grew(60);

		const stream = liveStream();
		rig.lesson.server.stream = stream;
		await rig.typeInComposer("Next question");
		await rig.sendComposer();
		rig.lesson.layout.place("u_sent", 700, 100);
		await rig.lesson.layout.grew(60);

		rig.lesson.layout.learnerScrollTo(50);
		await flush(60);
		assert.equal(rig.lesson.layout.scrollTop(), 50);
		rig.scrollToCalls.length = 0;

		stream.push({ type: "agent_start" });
		stream.push({ type: "message_start", message: assistantText("a2", "Answer after scroll", 3) });
		rig.lesson.layout.place("a2", 800, 1500);
		await flush(60);
		await rig.lesson.layout.grew(100);

		assert.equal(rig.scrollToCalls.length, 1);
		assert.equal(rig.scrollToCalls[0]!.behavior, "smooth");
		assert.ok(near(rig.lesson.layout.rowTop("a2"), 16));
	});

	// plan 061 part 2: an answer arriving in one piece after turnRunning turned false moves the view once; the record id swap does not move it a second time
	it("moves once for a one-piece answer after turnRunning ends and ignores the record id swap", async () => {
		const rig = createStayPutRig({
			messages: earlier(),
			turns: [turnFor("a1")],
			scrollTop: 308,
			place: (lesson) => {
				lesson.layout.place("u1", 0, 200);
				lesson.layout.place("a1", 200, 500);
			},
		});
		await rig.lesson.layout.grew(60);

		const stream = liveStream();
		rig.lesson.server.stream = stream;
		rig.lesson.server.turnInFlight = true;
		rig.lesson.emit("turn-started", { chatId: "c1" });
		await flush(60);
		rig.scrollToCalls.length = 0;

		const onePiece = assistantText("local_a2", "Complete answer in one piece", 3);
		stream.push({ type: "agent_start" });
		stream.push({ type: "message_start", message: onePiece });
		stream.push({ type: "message_end", message: onePiece });
		rig.lesson.layout.place("local_a2", 700, 1500);
		rig.lesson.server.turnInFlight = false;
		rig.lesson.server.messages = [...earlier(), onePiece];
		stream.end();
		await flush(60);
		await rig.lesson.layout.grew(100);
		await rig.lesson.layout.grew(100);
		rig.lesson.layout.place("local_a2", 700, 1500);

		assert.equal(rig.scrollToCalls.length, 1, "moved once when the one-piece answer row appeared");
		assert.equal(rig.scrollToCalls[0]!.behavior, "smooth");
		assert.ok(near(rig.lesson.layout.rowTop("local_a2"), 16));

		// Server record replaces local_a2 with msg_2.
		rig.lesson.server.messages = [...earlier(), assistantText("msg_2", "Complete answer in one piece", 3)];
		rig.lesson.server.turns = [turnFor("a1"), turnFor("msg_2")];
		rig.lesson.layout.place("msg_2", 700, 1500);
		rig.lesson.emit("turn-settled", { chatId: "c1" });
		await flush(100);
		await rig.lesson.layout.grew(100);

		assert.equal(rig.scrollToCalls.length, 1, "record id swap does not move the view a second time");
		assert.ok(near(rig.lesson.layout.rowTop("msg_2"), 16));
	});

	// plan 061 part 2: a server turn (turn-started) stays put while waiting and moves smoothly to the answer's first row when it appears
	it("behaves the same on a server turn (turn-started) as on a send", async () => {
		const rig = createStayPutRig({
			messages: earlier(),
			turns: [turnFor("a1")],
			scrollTop: 308,
			place: (lesson) => {
				lesson.layout.place("u1", 0, 200);
				lesson.layout.place("a1", 200, 500);
			},
		});
		await rig.lesson.layout.grew(60);
		rig.lesson.layout.scroller.scrollTop = 308;
		await flush(30);
		rig.scrollToCalls.length = 0;

		const stream = liveStream();
		rig.lesson.server.stream = stream;
		rig.lesson.server.turnInFlight = true;
		rig.lesson.emit("turn-started", { chatId: "c1" });
		await flush(60);
		assert.equal(rig.lesson.layout.scrollTop(), 308, "stays put when server turn starts");
		assert.equal(rig.scrollToCalls.length, 0);

		stream.push({ type: "agent_start" });
		stream.push({ type: "message_start", message: assistantText("a2", "Server-triggered answer", 3) });
		rig.lesson.layout.place("a2", 700, 1500);
		await flush(60);
		await rig.lesson.layout.grew(100);

		assert.equal(rig.scrollToCalls.length, 1);
		assert.equal(rig.scrollToCalls[0]!.behavior, "smooth");
		assert.ok(near(rig.lesson.layout.rowTop("a2"), 16));
	});

	// plan 061 part 2: typing at the bottom follows the growing dock until newestAnswerStartId reaches top + 16 px, then holds; shrinking the dock does not move it
	it("follows typing at the bottom until the newest answer's first row reaches top + 16 px, then holds across growth and shrink", async () => {
		const rig = createStayPutRig({
			messages: earlier(),
			turns: [turnFor("a1")],
			initialDockHeight: 112,
			scrollTop: 108,
			place: (lesson) => {
				lesson.layout.place("u1", 0, 200);
				lesson.layout.place("a1", 200, 300);
			},
		});
		await rig.lesson.layout.grew(60);
		await flush(30);
		rig.lesson.layout.scroller.scrollTop = rig.lesson.layout.bottom();
		rig.lesson.layout.learnerScrollTo(0);
		rig.lesson.layout.learnerScrollTo(rig.lesson.layout.bottom());
		await flush(30);

		// Dock grows while a1 is still below top + 16 px: view follows.
		rig.setDockHeight(160);
		await rig.lesson.layout.grew(100);
		await rig.lesson.layout.grew(100);
		await flush(1500);
		assert.ok(rig.lesson.layout.scrollTop() > 108, `followed growing dock while answer start was below top + 16 px (scrollTop ${rig.lesson.layout.scrollTop()})`);
		assert.ok(rig.lesson.layout.rowTop("a1") > 16);

		// Dock grows past the point where a1 would go above top + 16 px: view holds a1 at top + 16 px (scrollTop = 200 - 16 = 184).
		rig.setDockHeight(220);
		await rig.lesson.layout.grew(100);
		await rig.lesson.layout.grew(100);
		assert.ok(near(rig.lesson.layout.rowTop("a1"), 16), `held newest answer start at top + 16 px (rowTop ${rig.lesson.layout.rowTop("a1")}, scrollTop ${rig.lesson.layout.scrollTop()})`);

		// Further dock growth keeps the hold.
		rig.setDockHeight(300);
		await rig.lesson.layout.grew(100);
		await rig.lesson.layout.grew(100);
		assert.ok(near(rig.lesson.layout.rowTop("a1"), 16), `kept hold on further dock growth (rowTop ${rig.lesson.layout.rowTop("a1")})`);

		// Shrinking the dock afterwards does not move the view.
		const heldTop = rig.lesson.layout.scrollTop();
		rig.setDockHeight(220);
		await rig.lesson.layout.grew(100);
		await rig.lesson.layout.grew(100);
		assert.equal(rig.lesson.layout.scrollTop(), heldTop, "shrinking the dock does not move the view");
	});

	// plan 061 part 2: without a drawn newest answer row, typing at the bottom follows the growing dock unchanged
	it("follows typing to the bottom normally when there is no drawn newest answer", async () => {
		const rig = createStayPutRig({
			messages: earlier(),
			turns: [],
			initialDockHeight: 112,
			scrollTop: 108,
			place: (lesson) => {
				lesson.layout.place("u1", 0, 200);
				lesson.layout.place("a1", 200, 300);
			},
		});
		await rig.lesson.layout.grew(60);
		rig.lesson.layout.scroller.scrollTop = rig.lesson.layout.bottom();
		await flush(30);

		rig.setDockHeight(300);
		await rig.lesson.layout.grew(100);
		await rig.lesson.layout.grew(100);
		await flush(1500);
		assert.ok(near(rig.lesson.layout.scrollTop(), rig.lesson.layout.bottom()), `without a drawn newest answer, typing follows all the way to the bottom (scrollTop ${rig.lesson.layout.scrollTop()}, bottom ${rig.lesson.layout.bottom()})`);
	});

	// plan 061 part 2: when the newest answer is taller than the viewport and the learner is at the bottom (scrollTop > holdTop), dock growth does not jump upward to holdTop
	it("does not jump upward to holdTop when typing at the bottom of an answer taller than the viewport", async () => {
		const rig = createStayPutRig({
			messages: earlier(),
			turns: [turnFor("a1")],
			initialDockHeight: 112,
			scrollTop: 800,
			place: (lesson) => {
				lesson.layout.place("u1", 0, 200);
				lesson.layout.place("a1", 200, 1200);
			},
		});
		await rig.lesson.layout.grew(60);
		await flush(30);
		const holdTop = 200 - 16;
		rig.lesson.layout.scroller.scrollTop = rig.lesson.layout.bottom();
		rig.lesson.layout.learnerScrollTo(0);
		rig.lesson.layout.learnerScrollTo(rig.lesson.layout.bottom());
		await flush(30);

		const beforeGrow = rig.lesson.layout.scrollTop();
		assert.ok(beforeGrow > holdTop, `precondition: learner is at the bottom past holdTop (scrollTop ${beforeGrow}, holdTop ${holdTop})`);

		rig.setDockHeight(220);
		await rig.lesson.layout.grew(100);
		await rig.lesson.layout.grew(100);
		await flush(1500);

		assert.ok(rig.lesson.layout.scrollTop() >= beforeGrow, `scrollTop did not jump upward to holdTop (before ${beforeGrow}, after ${rig.lesson.layout.scrollTop()}, holdTop ${holdTop})`);
		assert.ok(near(rig.lesson.layout.scrollTop(), rig.lesson.layout.bottom()), `stays at the bottom while typing (scrollTop ${rig.lesson.layout.scrollTop()}, bottom ${rig.lesson.layout.bottom()})`);
	});
});
