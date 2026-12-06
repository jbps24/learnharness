import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	initialDrawnStart,
	newestSendId,
	trimmedStart,
	type LhMessage,
} from "../src/core/index.ts";

const makeUser = (id: string, text = "hello"): LhMessage =>
	({ id, role: "user", content: text, timestamp: 1 }) as never;

const makeAssistant = (id: string, text = "reply"): LhMessage =>
	({ id, role: "assistant", content: [{ type: "text", text }], timestamp: 2 }) as never;

const makeQuizCall = (id: string, callId: string): LhMessage =>
	({
		id,
		role: "assistant",
		content: [{
			type: "toolCall",
			id: callId,
			name: "quiz",
			arguments: { question: "Question?", options: ["A", "B"], correctIndex: 0 },
		}],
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
			questionText: "Question?",
			dontKnow: false,
			answers: ["A"],
			answeredAt: "2026-12-06T00:00:00.000Z",
		},
		timestamp: 3,
	}) as never;

const makeMarker = (
	id: string,
	customType: "break-taken" | "break-skipped" | "break-ended" | "clock-reset" | "subagent-steer",
): LhMessage =>
	({
		id,
		role: "custom",
		customType,
		content: customType,
		display: true,
		details: {},
		timestamp: 4,
	}) as never;

function makePairs(count: number): LhMessage[] {
	const out: LhMessage[] = [];
	for (let i = 0; i < count; i++) {
		out.push(makeUser(`u-${i}`, `turn ${i}`));
		out.push(makeAssistant(`a-${i}`, `answer ${i}`));
	}
	return out;
}

describe("drawn-history trim (plan 048 part 2)", () => {
	const twelvePairs = makePairs(12);
	const initStart = initialDrawnStart(twelvePairs);

	// plan 048 part 2: trimmedStart from 0 gives initialDrawnStart; from a start beyond it, gives that start unchanged
	it("trimmedStart returns initialDrawnStart from 0 and leaves starts at or beyond it unchanged", () => {
		assert.ok(initStart > 0);
		assert.equal(trimmedStart(twelvePairs, 0, []), initStart);
		assert.equal(trimmedStart(twelvePairs, initStart, []), initStart);
		assert.equal(trimmedStart(twelvePairs, initStart + 2, []), initStart + 2);
	});

	// plan 048 part 2: trimmedStart on empty messages returns 0
	it("trimmedStart returns 0 for empty messages", () => {
		assert.equal(trimmedStart([], 0, []), 0);
	});

	// plan 048 part 2: a keepIds message with index >= current and < next leaves current unchanged
	it("trimmedStart keeps current when a keepIds message sits at current, between current and next, or at next - 1", () => {
		assert.equal(trimmedStart(twelvePairs, 0, [twelvePairs[0]!.id]), 0);
		assert.equal(trimmedStart(twelvePairs, 3, [twelvePairs[5]!.id]), 3);
		assert.equal(trimmedStart(twelvePairs, 3, [twelvePairs[initStart - 1]!.id]), 3);
	});

	// plan 048 part 2: a keepIds message before current, at or after next, or an unknown id does not prevent the trim
	it("trimmedStart trims when keepIds only names messages before current, at or after next, or unknown ids", () => {
		assert.equal(trimmedStart(twelvePairs, 5, [twelvePairs[4]!.id]), initStart);
		assert.equal(trimmedStart(twelvePairs, 3, [twelvePairs[initStart]!.id]), initStart);
		assert.equal(trimmedStart(twelvePairs, 3, [twelvePairs[initStart + 1]!.id]), initStart);
		assert.equal(trimmedStart(twelvePairs, 3, ["unknown-message-id"]), initStart);
	});

	// plan 048 part 2: newestSendId is null for [] and when no learner send exists
	it("newestSendId returns null for empty messages or sessions with no learner send", () => {
		assert.equal(newestSendId([]), null);
		assert.equal(newestSendId([makeAssistant("a-only")]), null);
	});

	// plan 048 part 2: newestSendId returns the newest user message id for text
	it("newestSendId returns the newest user message id for text sends", () => {
		assert.equal(newestSendId(twelvePairs), "u-11");
		assert.equal(newestSendId([...twelvePairs, makeUser("u-12", "latest")]), "u-12");
	});

	// plan 048 part 2: newestSendId returns the answer's toolResult for an answered question
	it("newestSendId returns the answer toolResult id for an answered question", () => {
		const withAnswer = [
			...twelvePairs,
			makeQuizCall("a-q", "call-q1"),
			makeQuizAnswer("r-q1", "call-q1"),
		];
		assert.equal(newestSendId(withAnswer), "r-q1");
		assert.equal(newestSendId([...withAnswer, makeAssistant("a-after")]), "r-q1");
	});

	// plan 048 part 2: newestSendId skips break-taken, break-skipped, break-ended, clock-reset and subagent-steer messages
	it("newestSendId skips break-taken, break-skipped, break-ended, clock-reset, and subagent-steer messages", () => {
		const skippedTypes = [
			"break-taken",
			"break-skipped",
			"break-ended",
			"clock-reset",
			"subagent-steer",
		] as const;

		for (const customType of skippedTypes) {
			assert.equal(
				newestSendId([...twelvePairs, makeMarker(`m-${customType}`, customType)]),
				"u-11",
				`expected ${customType} to be skipped after u-11`,
			);
			assert.equal(
				newestSendId([makeMarker(`only-${customType}`, customType), makeAssistant("a-0")]),
				null,
				`expected ${customType} alone to yield null`,
			);
		}
	});
});
