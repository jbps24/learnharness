import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
	assistantAsking,
	assistantText,
	cleanup,
	flush,
	liveStream,
	mountLesson,
	turnFor,
	userMessage,
	type Lesson,
} from "./helpers/reading-position.tsx";

const foldedBar = (lesson: Lesson) => lesson.host.querySelector('[data-testid="question-dock-bar"]');

describe("question dock at the reading position (plan 029 part 2)", () => {
	afterEach(cleanup);

	// plan 029 part 2: with the view resting above the bottom after a stop, the dock shows its folded bar even though the content just grew (the growth mute must not keep it open); it opens when the learner reaches the bottom
	it("folds to the bar after a stop above the bottom and opens when the learner reaches the bottom", async () => {
		const messages = [userMessage("u1", "First question", 1), assistantText("a1", "First answer", 2)];
		const lesson = mountLesson({
			messages,
			scrollTop: 400,
			place: (layout) => { layout.place("u1", 0, 300); layout.place("a1", 300, 700); },
		});
		await lesson.layout.grew(60);

		const stream = liveStream();
		lesson.server.stream = stream;
		lesson.server.turnInFlight = true;
		lesson.emit("turn-started", { chatId: "c1" });
		await flush(60);
		stream.push({ type: "agent_start" });
		stream.push({ type: "message_start", message: assistantAsking("a2", "A long explanation before the question.", 3) });
		stream.push({ type: "tool_execution_end", toolCallId: "q_a2", toolName: "ask_user_question", isError: false, result: { content: [{ type: "text", text: "Question posed" }], details: null } });
		await flush(60);

		for (const height of [100, 300, 700, 1500, 4000]) {
			lesson.layout.place("a2", 1000, height);
			await lesson.layout.grew(350);
		}
		const top = lesson.layout.rowTop("a2");
		assert.ok(top <= 16 && top >= -48, `precondition: the view stopped at the answer start (row top ${top}, scrollTop ${lesson.layout.scrollTop()})`);

		// The answer is still growing below the stop point; the learner has not scrolled.
		lesson.layout.place("a2", 1000, 4200);
		await lesson.layout.grew(30);
		lesson.layout.learnerScrollTo(lesson.layout.scrollTop());
		await flush(30);
		assert.ok(foldedBar(lesson), "the question dock shows its folded bar while the view rests above the bottom");

		lesson.layout.learnerScrollTo(lesson.layout.bottom());
		await flush(100);
		assert.equal(foldedBar(lesson), null, "the dock opens once the learner reaches the bottom");
	});

	// plan 029 part 2: with the view resting above the bottom after a landing, the dock shows its folded bar; it opens when the learner reaches the bottom
	it("folds to the bar after a landing above the bottom and opens when the learner reaches the bottom", async () => {
		const messages = [userMessage("u1", "First question", 1), assistantAsking("a1", "A long explanation before the question.", 2)];
		const lesson = mountLesson({
			messages,
			server: { messages, turns: [turnFor("a1")] },
			place: (layout) => { layout.place("u1", 0, 200); layout.place("a1", 200, 3000); },
		});
		await lesson.layout.grew(100);
		await flush(700);

		assert.ok(Math.abs(lesson.layout.rowTop("a1") - 16) <= 5, `precondition: the view landed on the answer start (row top ${lesson.layout.rowTop("a1")})`);
		assert.ok(foldedBar(lesson), "the question dock shows its folded bar after the landing");

		lesson.layout.learnerScrollTo(lesson.layout.bottom());
		await flush(100);
		assert.equal(foldedBar(lesson), null, "the dock opens once the learner reaches the bottom");
	});
});
