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

describe("reading position during a live turn (plan 029 part 2)", () => {
	afterEach(cleanup);

	// plan 029 part 2: while the view follows, once the first assistant row's top is at or above the scroller's top + 16 px the view stops (stopScroll); the row stays where it is and the answer grows below it
	it("stops following once the answer's first row reaches the top of the scroller", async () => {
		const lesson = mountLesson({
			messages: earlier(),
			scrollTop: 400,
			place: (layout) => { layout.place("u1", 0, 300); layout.place("a1", 300, 700); },
		});
		await lesson.layout.grew(60);

		await startTurn(lesson, "Start of the answer");
		await growAnswer(lesson, "a2", 1000, [100, 300, 700, 1500, 3000]);

		const top = lesson.layout.rowTop("a2");
		assert.ok(top <= 16, `the answer's first row reached the top (row top ${top}, scrollTop ${lesson.layout.scrollTop()})`);
		assert.ok(top >= -48, `the first row stays at the top and was not followed away (row top ${top}, scrollTop ${lesson.layout.scrollTop()}, bottom ${lesson.layout.bottom()})`);
	});

	// plan 029 part 2: the learner's own message row is not the answer start; a tall learner row passing the top does not stop the follow
	it("does not stop at a tall learner message row before the answer", async () => {
		const messages = [...earlier(), userMessage("u2", "A long question", 3)];
		const lesson = mountLesson({
			messages,
			server: { messages },
			scrollTop: 1200,
			place: (layout) => { layout.place("u1", 0, 300); layout.place("a1", 300, 700); layout.place("u2", 1000, 800); },
		});
		await lesson.layout.grew(60);

		await startTurn(lesson, "Start of the answer");
		await growAnswer(lesson, "a2", 1800, [100, 600, 1500, 3000]);

		const top = lesson.layout.rowTop("a2");
		assert.ok(top <= 16 && top >= -48, `the follow went past the learner row and stopped at the answer start (row top ${top}, scrollTop ${lesson.layout.scrollTop()})`);
	});

	// plan 029 part 2: the view was not at the bottom when the turn started -> nothing changes (no follow, no jump)
	it("neither follows nor jumps when the view was not at the bottom at turn start", async () => {
		const lesson = mountLesson({
			messages: earlier(),
			scrollTop: 150,
			place: (layout) => { layout.place("u1", 0, 300); layout.place("a1", 300, 1700); },
		});
		await lesson.layout.grew(60);
		lesson.layout.learnerScrollTo(150);

		await startTurn(lesson, "Start of the answer");
		await growAnswer(lesson, "a2", 2000, [100, 800, 3000]);

		assert.equal(lesson.layout.scrollTop(), 150);
	});

	// plan 029 part 2: an answer shorter than the space above the stop point never reaches it; the view behaves as today (stays at the bottom)
	it("keeps following to the bottom when the answer stays short", async () => {
		const lesson = mountLesson({
			messages: earlier(),
			scrollTop: 400,
			place: (layout) => { layout.place("u1", 0, 300); layout.place("a1", 300, 700); },
		});
		await lesson.layout.grew(60);

		await startTurn(lesson, "Short answer");
		await growAnswer(lesson, "a2", 1000, [100]);

		assert.ok(lesson.layout.scrollTop() > 400, "the view still follows the growing answer");
		assert.ok(lesson.layout.rowTop("a2") > 16, "the answer start never reached the stop point");
	});

	// plan 029 part 2: the learner scrolls during the turn -> their position wins, the turn's stop is dropped
	it("leaves the learner's position alone when they scroll during the turn", async () => {
		const lesson = mountLesson({
			messages: earlier(),
			scrollTop: 400,
			place: (layout) => { layout.place("u1", 0, 300); layout.place("a1", 300, 700); },
		});
		await lesson.layout.grew(60);

		await startTurn(lesson, "Start of the answer");
		await growAnswer(lesson, "a2", 1000, [300]);
		lesson.layout.learnerScrollTo(200);
		await flush(60);
		await growAnswer(lesson, "a2", 1000, [1500, 3000]);

		assert.ok(Math.abs(lesson.layout.scrollTop() - 200) <= 5, `the learner's position wins (scrollTop ${lesson.layout.scrollTop()})`);
	});
});
