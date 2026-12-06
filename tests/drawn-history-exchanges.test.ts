import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	DRAW_STATUS_MIN,
	DRAWN_EXCHANGES,
	drawStatusNeeded,
	initialDrawnStart,
	showEarlierStart,
	type LhMessage,
} from "../src/core/index.ts";

const userText = (id: string, text = "hi"): LhMessage =>
	({ id, role: "user", content: text, timestamp: 1 }) as never;

const assistantText = (id: string, text = "ok"): LhMessage =>
	({ id, role: "assistant", content: [{ type: "text", text }], timestamp: 2 }) as never;

const assistantQuiz = (id: string, callIds: string[]): LhMessage =>
	({
		id,
		role: "assistant",
		content: callIds.map((callId) => ({
			type: "toolCall",
			id: callId,
			name: "quiz",
			arguments: { question: "Q?", options: ["A", "B"], correctIndex: 0 },
		})),
		timestamp: 2,
	}) as never;

const quizAnswer = (id: string, callId: string): LhMessage =>
	({
		id,
		role: "toolResult",
		toolCallId: callId,
		toolName: "quiz",
		content: [{ type: "text", text: "A" }],
		isError: false,
		details: {
			kind: "quiz",
			questionText: "Q?",
			dontKnow: false,
			answers: ["A"],
			answeredAt: "2026-12-06T00:00:00.000Z",
		},
		timestamp: 3,
	}) as never;

function makeExchanges(k: number, replyChars = 2): LhMessage[] {
	const out: LhMessage[] = [];
	const reply = "y".repeat(replyChars);
	for (let i = 0; i < k; i++) {
		out.push(userText(`u-${i}`, `q-${i}`));
		out.push(assistantText(`a-${i}`, reply));
	}
	return out;
}

describe("drawn-history exchanges (plan 046 part 1)", () => {
	// plan 046 part 1: DRAWN_EXCHANGES === 5
	it("exports DRAWN_EXCHANGES === 5", () => {
		assert.equal(DRAWN_EXCHANGES, 5);
	});

	// plan 046 part 1: 0 messages -> initialDrawnStart is 0
	it("returns 0 for 0 messages", () => {
		assert.equal(initialDrawnStart([]), 0);
	});

	// plan 046 part 1: 1, 4 and 5 exchanges -> 0 (drawn whole, no divider)
	it("returns 0 for 1, 4 and 5 exchanges", () => {
		assert.equal(initialDrawnStart(makeExchanges(1)), 0);
		assert.equal(initialDrawnStart(makeExchanges(4)), 0);
		assert.equal(initialDrawnStart(makeExchanges(5)), 0);
	});

	// plan 046 part 1: 6 exchanges -> boundary after 2nd user message; 12 exchanges -> boundary after 8th user message
	it("starts at the 5th boundary from the end for 6 and 12 exchanges", () => {
		assert.equal(initialDrawnStart(makeExchanges(6)), 3);
		assert.equal(initialDrawnStart(makeExchanges(12)), 15);
	});

	// plan 046 part 1: size does not matter (200 KB replies vs tiny; tiny earlier part still cuts)
	it("ignores message size and has no small-rest rule", () => {
		const tiny = makeExchanges(6, 2);
		const huge = makeExchanges(6, 200_000);
		assert.equal(initialDrawnStart(huge), initialDrawnStart(tiny));
		assert.equal(initialDrawnStart(tiny), 3);
	});

	// plan 046 part 1: showEarlierStart with 12 exchanges steps from initial start -> after 3rd user -> 0 -> 0
	it("showEarlierStart steps 5 exchanges earlier and clamps at 0", () => {
		const msgs = makeExchanges(12);
		const s1 = initialDrawnStart(msgs);
		assert.equal(s1, 15);
		const s2 = showEarlierStart(msgs, s1);
		assert.equal(s2, 5);
		const s3 = showEarlierStart(msgs, s2);
		assert.equal(s3, 0);
		assert.equal(showEarlierStart(msgs, 0), 0);
	});

	// plan 046 part 1: unclean stretch counts only clean boundaries; window can cover > 5 user messages without splitting mid-call
	it("counts only clean boundaries across an unclean tool-call stretch", () => {
		const msgs: LhMessage[] = [
			userText("u-0"),
			assistantText("a-1"),
			userText("u-2"),
			assistantText("a-3"),
			userText("u-4"),
			assistantText("a-5"),
			userText("u-6"),
			assistantText("a-7"),
			userText("u-8"),
			assistantText("a-9"),
			userText("u-10"),
			assistantQuiz("aq-11", ["q1", "q2"]),
			quizAnswer("r-12", "q1"),
			userText("u-13"),
			userText("u-14"),
			assistantText("a-15"),
			quizAnswer("r-16", "q2"),
			assistantText("a-17"),
			userText("u-18"),
			assistantText("a-19"),
			userText("u-20"),
			assistantText("a-21"),
		];
		// clean boundaries: [0,1,3,5,7,9,11,17,19,21]; the 5th from the end is 9
		assert.equal(initialDrawnStart(msgs), 9);
	});

	// plan 046 part 1: drawStatusNeeded with DRAW_STATUS_MIN: true for >= 82_944 chars, false below
	it("drawStatusNeeded checks DRAW_STATUS_MIN threshold", () => {
		const makeSized = (id: string, target: number): LhMessage => {
			const base = JSON.stringify(userText(id, "")).length;
			return userText(id, "x".repeat(Math.max(0, target - base)));
		};
		const msgs = [makeSized("u-0", DRAW_STATUS_MIN - 1), makeSized("u-1", DRAW_STATUS_MIN)];
		assert.equal(drawStatusNeeded(msgs, 0, 1), false);
		assert.equal(drawStatusNeeded(msgs, 1, 2), true);
	});
});
