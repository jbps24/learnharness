import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { drawnBoundaries, initialDrawnStart, type LhMessage } from "../src/core/index.ts";

const makeUser = (id: string, text = "learner message"): LhMessage =>
	({ id, role: "user", content: text, timestamp: 1 }) as never;

const makeAssistant = (id: string, text = "tutor reply"): LhMessage =>
	({ id, role: "assistant", content: [{ type: "text", text }], timestamp: 2 }) as never;

const makeToolCallAssistant = (id: string, callId: string, toolName = "quiz"): LhMessage =>
	({
		id,
		role: "assistant",
		content: [
			{
				type: "toolCall",
				id: callId,
				name: toolName,
				arguments: { question: "Q?", options: ["A", "B"], correctIndex: 0 },
			},
		],
		timestamp: 2,
	}) as never;

const makeQuizAnswer = (id: string, callId: string): LhMessage =>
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

const makeMarker = (id: string, customType: "break-taken" | "break-ended"): LhMessage =>
	({
		id,
		role: "custom",
		customType,
		content: "",
		display: true,
		details: {},
		timestamp: 4,
	}) as never;

const makePairs = (prefix: string, count: number): LhMessage[] =>
	Array.from({ length: count }, (_, i) => [
		makeUser(`${prefix}-u${i}`, `user ${i}`),
		makeAssistant(`${prefix}-a${i}`, `assistant ${i}`),
	]).flat();

describe("drawnBoundaries with unanswered tool calls", () => {
	// plan 048 part 1: an assistant message with an unanswered tool call followed by break-taken, break-ended, and 8 pairs
	it("allows boundaries after an unanswered tool call followed by break markers and 8 pairs", () => {
		const prefix: LhMessage[] = [
			makeToolCallAssistant("a-unanswered", "call-never-answered"),
			makeMarker("m-break-taken", "break-taken"),
			makeMarker("m-break-ended", "break-ended"),
		];
		const pairs = makePairs("p", 8);
		const msgs = [...prefix, ...pairs];

		const boundaries = drawnBoundaries(msgs);
		const afterEachPairUser = Array.from({ length: 8 }, (_, i) => prefix.length + i * 2 + 1);
		for (const b of afterEachPairUser) {
			assert.equal(boundaries.includes(b), true, `expected boundary at ${b}`);
		}
		assert.equal(initialDrawnStart(msgs), afterEachPairUser[3]);
	});

	// plan 048 part 1: two unanswered tool calls at different places give the same result for the 8 pairs after the second one
	it("allows boundaries after two unanswered tool calls at different places", () => {
		const prefix: LhMessage[] = [
			makeToolCallAssistant("a-unanswered-1", "call-never-answered-1"),
			...makePairs("early", 1),
			makeToolCallAssistant("a-unanswered-2", "call-never-answered-2"),
			makeMarker("m-break-taken", "break-taken"),
			makeMarker("m-break-ended", "break-ended"),
		];
		const pairs = makePairs("tail", 8);
		const msgs = [...prefix, ...pairs];

		const boundaries = drawnBoundaries(msgs);
		const afterEachPairUser = Array.from({ length: 8 }, (_, i) => prefix.length + i * 2 + 1);
		for (const b of afterEachPairUser) {
			assert.equal(boundaries.includes(b), true, `expected boundary at ${b}`);
		}
		assert.equal(initialDrawnStart(msgs), afterEachPairUser[3]);
	});

	// plan 048 part 1: a call at index i whose result is at index j gives no boundary b with i < b <= j, and j + 1 is a boundary when the result is a learner answer
	it("still blocks boundaries while a later-answered tool call is open", () => {
		const msgs: LhMessage[] = [
			makeUser("u0"),
			makeToolCallAssistant("a1", "q1"), // i = 1
			makeUser("u2", "mid-question user message"),
			makeAssistant("a3", "waiting"),
			makeQuizAnswer("r4", "q1"), // j = 4
			makeAssistant("a5", "after answer"),
		];

		const boundaries = drawnBoundaries(msgs);
		assert.deepEqual(boundaries, [0, 1, 5]);
		for (let b = 2; b <= 4; b++) {
			assert.equal(boundaries.includes(b), false, `expected no boundary at ${b}`);
		}
	});

	// plan 048 part 1: a session without tool calls gives 0 and the index right after each user message except one at the very end
	it("preserves boundaries for sessions without tool calls", () => {
		const complete = makePairs("s", 3);
		assert.deepEqual(drawnBoundaries(complete), [0, 1, 3, 5]);

		const trailingUser = [...complete, makeUser("u-end", "last")];
		assert.deepEqual(drawnBoundaries(trailingUser), [0, 1, 3, 5]);

		const singleTrailingUser = [...makePairs("t", 2), makeUser("u-last", "last")];
		assert.deepEqual(drawnBoundaries(singleTrailingUser), [0, 1, 3]);
	});
});
