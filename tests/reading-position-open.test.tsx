import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { LhMessage } from "../src/core/index.ts";
import {
	assistantText,
	cleanup,
	flush,
	liveStream,
	mountLesson,
	setHash,
	turnFor,
	userMessage,
	type Layout,
} from "./helpers/reading-position.tsx";

const near = (actual: number, expected: number, slack = 5) => Math.abs(actual - expected) <= slack;

const history = (): LhMessage[] => [
	userMessage("u1", "First question", 1),
	assistantText("a1", "First answer", 2),
	userMessage("u2", "Second question", 3),
	assistantText("a2", "Second answer", 4),
];

const placeHistory = (layout: Layout) => {
	layout.place("u1", 0, 200);
	layout.place("a1", 200, 800);
	layout.place("u2", 1000, 100);
	layout.place("a2", 1100, 1500);
};

describe("reading position on open (plan 029 part 2)", () => {
	afterEach(cleanup);

	// plan 029 part 2: when the lesson view mounts and the record and turns are in, the newest answer's first row sits 16 px below the scroller's top
	it("lands the newest answer start 16 px below the scroller top", async () => {
		const messages = history();
		const lesson = mountLesson({ messages, server: { messages, turns: [turnFor("a1"), turnFor("a2")] }, place: placeHistory });
		await lesson.layout.grew(100);
		await flush(500);

		assert.ok(lesson.host.querySelector("#message-a2"), "precondition: the answer start is drawn");
		assert.ok(near(lesson.layout.scrollTop(), 1100 - 16), `scrollTop ${lesson.layout.scrollTop()} should put the answer start 16 px below the top (bottom is ${lesson.layout.bottom()})`);
		assert.ok(near(lesson.layout.rowTop("a2"), 16));
	});

	// plan 029 part 2: a session-navigation arrival target (URL hash) wins over the landing
	it("lets a hash arrival target win over the newest-answer landing", async () => {
		setHash("#message-a1");
		const messages = history();
		const lesson = mountLesson({ messages, server: { messages, turns: [turnFor("a1"), turnFor("a2")] }, place: placeHistory });
		await lesson.layout.grew(100);
		await flush(700);

		assert.ok(near(lesson.layout.scrollTop(), 200 - 16), `scrollTop ${lesson.layout.scrollTop()} should rest on the hash target, not the newest answer`);
	});

	// plan 029 part 2: undefined newestAnswerStartId (no turn entry) -> today's bottom landing
	it("lands at the bottom when there is no answer start", async () => {
		const messages = history();
		const lesson = mountLesson({ messages, server: { messages, turns: [] }, place: placeHistory });
		await lesson.layout.grew(100);
		await flush(500);

		assert.ok(near(lesson.layout.scrollTop(), lesson.layout.bottom()), `scrollTop ${lesson.layout.scrollTop()} should be the bottom ${lesson.layout.bottom()}`);
	});

	// plan 029 part 2: an answer start that is not drawn (in the earlier history) -> today's bottom landing
	it("lands at the bottom when the answer start is in the earlier history and not drawn", async () => {
		const bytes = 35_000;
		const messages: LhMessage[] = [];
		for (let i = 0; i < 10; i++) {
			messages.push({ id: `u-${i}`, role: "user", content: `Q${i}${"x".repeat(bytes)}`, timestamp: 1 } as LhMessage);
			messages.push(assistantText(`a-${i}`, `A${i}${"y".repeat(bytes)}`, 2));
		}
		const lesson = mountLesson({
			messages,
			server: { messages, turns: [turnFor("a-0")] },
			place: (layout) => messages.forEach((m, i) => layout.place(m.id, i * 400, 400)),
		});
		await lesson.layout.grew(100);
		await flush(500);

		assert.equal(lesson.host.querySelector("#message-a-0"), null, "precondition: the answer start is not drawn");
		assert.ok(near(lesson.layout.scrollTop(), lesson.layout.bottom()), `scrollTop ${lesson.layout.scrollTop()} should be the bottom ${lesson.layout.bottom()}`);
	});

	// plan 029 part 2: a turn running at mount -> the stop-point rule applies instead of the landing
	it("applies the stop point instead of the landing when a turn is running at mount", async () => {
		const messages = [userMessage("u1", "First question", 1), assistantText("a1", "First answer", 2), userMessage("u3", "Third question", 3)];
		const stream = liveStream();
		const lesson = mountLesson({
			messages,
			server: { messages, turns: [turnFor("a1")], turnInFlight: true, stream },
			initiallyInFlight: true,
			scrollTop: 500,
			place: (layout) => { layout.place("u1", 0, 200); layout.place("a1", 200, 800); layout.place("u3", 1000, 100); },
		});
		await lesson.layout.grew(100);
		await flush(200);
		stream.push({ type: "agent_start" });
		stream.push({ type: "message_start", message: assistantText("a3", "Start of the answer", 4) });
		await flush(60);

		for (const height of [100, 300, 700, 1500, 3000]) {
			lesson.layout.place("a3", 1100, height);
			await lesson.layout.grew(350);
		}

		assert.ok(lesson.layout.scrollTop() > 200 - 16 + 100, `no landing on the older answer (scrollTop ${lesson.layout.scrollTop()})`);
		const top = lesson.layout.rowTop("a3");
		assert.ok(top <= 16 && top >= -48, `the follow stopped at the running turn's answer start (row top ${top}, scrollTop ${lesson.layout.scrollTop()}, bottom ${lesson.layout.bottom()})`);
	});
});
