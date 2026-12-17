import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { LhMessage } from "../src/core/index.ts";
import {
	assistantText,
	cleanup,
	flush,
	liveStream,
	mountLesson,
	userMessage,
	type Lesson,
} from "./helpers/reading-position.tsx";

// The answer of a teacher turn attached from the server (a wake / return turn):
// the view follows until the answer's first row reaches the top, then stops.
async function startTurn(lesson: Lesson, firstAnswer: string, id = "a2") {
	const stream = liveStream();
	lesson.server.stream = stream;
	lesson.server.turnInFlight = true;
	lesson.emit("turn-started", { chatId: "c1" });
	await flush(60);
	stream.push({ type: "agent_start" });
	stream.push({ type: "message_start", message: assistantText(id, firstAnswer, 3) });
	await flush(60);
	return stream;
}

async function growAnswer(lesson: Lesson, id: string, top: number, heights: number[]) {
	for (const height of heights) {
		lesson.layout.place(id, top, height);
		await lesson.layout.grew(350);
	}
}

const earlier = (): LhMessage[] => [userMessage("u1", "First question", 1), assistantText("a1", "First answer", 2)];

describe("reading position during a live turn (plan 061 part 2)", () => {
	afterEach(cleanup);

	// plan 061 part 2: view stays put on turn-started until the answer's first row appears, then moves to top + 16 px and does not follow later growth
	it("stays put while waiting, moves to the answer's first row when it appears, and ignores later growth", async () => {
		const lesson = mountLesson({
			messages: earlier(),
			scrollTop: 400,
			place: (layout) => { layout.place("u1", 0, 300); layout.place("a1", 300, 700); },
		});
		await lesson.layout.grew(60);
		lesson.layout.scroller.scrollTop = 400;
		await flush(30);

		const stream = liveStream();
		lesson.server.stream = stream;
		lesson.server.turnInFlight = true;
		lesson.emit("turn-started", { chatId: "c1" });
		await flush(60);
		assert.equal(lesson.layout.scrollTop(), 400,"view stays put while waiting");

		stream.push({ type: "agent_start" });
		stream.push({ type: "message_start", message: assistantText("a2", "Start of the answer", 3) });
		lesson.layout.place("a2", 1000, 1500);
		await flush(60);
		await lesson.layout.grew(100);

		const top = lesson.layout.rowTop("a2");
		assert.ok(Math.abs(top - 16) <= 5, `the view moved to the answer's first row at top + 16 px (row top ${top}, scrollTop ${lesson.layout.scrollTop()})`);

		await growAnswer(lesson, "a2", 1000, [2000, 3000]);
		assert.ok(Math.abs(lesson.layout.rowTop("a2") - 16) <= 5, `later growth does not move the view (row top ${lesson.layout.rowTop("a2")})`);
	});

	// plan 061 part 2: a tall learner row before the answer does not move the view; the move targets the answer's first row
	it("stays put past a tall learner message row and moves to the answer's first row", async () => {
		const messages = [...earlier(), userMessage("u2", "A long question", 3)];
		const lesson = mountLesson({
			messages,
			server: { messages },
			scrollTop: 1200,
			place: (layout) => { layout.place("u1", 0, 300); layout.place("a1", 300, 700); layout.place("u2", 1000, 800); },
		});
		await lesson.layout.grew(60);

		await startTurn(lesson, "Start of the answer");
		await growAnswer(lesson, "a2", 1800, [1500, 3000]);

		const top = lesson.layout.rowTop("a2");
		assert.ok(Math.abs(top - 16) <= 5, `moved to the answer start past the tall learner row (row top ${top}, scrollTop ${lesson.layout.scrollTop()})`);
	});

	// plan 061 part 2: when not at the bottom at turn start, the view stays put during the wait and moves to the answer's first row when it appears
	it("moves to the answer's first row even when the view was not at the bottom at turn start", async () => {
		const lesson = mountLesson({
			messages: earlier(),
			scrollTop: 150,
			place: (layout) => { layout.place("u1", 0, 300); layout.place("a1", 300, 1700); },
		});
		await lesson.layout.grew(60);
		lesson.layout.learnerScrollTo(150);

		const stream = liveStream();
		lesson.server.stream = stream;
		lesson.server.turnInFlight = true;
		lesson.emit("turn-started", { chatId: "c1" });
		await flush(60);
		assert.equal(lesson.layout.scrollTop(), 150, "view stays put during the wait");

		stream.push({ type: "agent_start" });
		stream.push({ type: "message_start", message: assistantText("a2", "Start of the answer", 3) });
		lesson.layout.place("a2", 2000, 1500);
		await flush(60);
		await lesson.layout.grew(100);

		const top = lesson.layout.rowTop("a2");
		assert.ok(Math.abs(top - 16) <= 5, `moved to the answer start even when not at bottom at turn start (row top ${top}, scrollTop ${lesson.layout.scrollTop()})`);
	});

	// plan 061 part 2: if the answer row is too near the end to reach top + 16 px, the scroll ends at the bottom (browser clamp)
	it("clamps at the bottom when a short answer is too near the end to reach top + 16 px", async () => {
		const lesson = mountLesson({
			messages: earlier(),
			scrollTop: 400,
			place: (layout) => { layout.place("u1", 0, 300); layout.place("a1", 300, 700); },
		});
		await lesson.layout.grew(60);

		await startTurn(lesson, "Short answer");
		await growAnswer(lesson, "a2", 1000, [100]);

		assert.equal(lesson.layout.scrollTop(), lesson.layout.bottom(), "scroll clamped at the bottom for a short answer");
		assert.ok(lesson.layout.rowTop("a2") > 16, "answer start stayed below top + 16 px due to bottom clamp");
	});

	// plan 061 part 2: the learner scrolls during the wait -> the move still happens when the answer appears, and later growth does not move the view
	it("still moves to the answer's first row when the learner scrolls during the wait", async () => {
		const lesson = mountLesson({
			messages: earlier(),
			scrollTop: 400,
			place: (layout) => { layout.place("u1", 0, 300); layout.place("a1", 300, 700); },
		});
		await lesson.layout.grew(60);

		const stream = liveStream();
		lesson.server.stream = stream;
		lesson.server.turnInFlight = true;
		lesson.emit("turn-started", { chatId: "c1" });
		await flush(60);

		lesson.layout.learnerScrollTo(150);
		await flush(60);
		assert.equal(lesson.layout.scrollTop(), 150);

		stream.push({ type: "agent_start" });
		stream.push({ type: "message_start", message: assistantText("a2", "Start of the answer", 3) });
		lesson.layout.place("a2", 1000, 1500);
		await flush(60);
		await lesson.layout.grew(100);

		assert.ok(Math.abs(lesson.layout.rowTop("a2") - 16) <= 5, `moved to the answer start despite scrolling during the wait (row top ${lesson.layout.rowTop("a2")})`);

		await growAnswer(lesson, "a2", 1000, [2500]);
		assert.ok(Math.abs(lesson.layout.rowTop("a2") - 16) <= 5, "later growth does not move the view");
	});
});
