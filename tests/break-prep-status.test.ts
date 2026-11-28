import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { breakPrepStatus, returnTurnWritten, type BreakPrepFacts } from "../src/core/breaks.ts";
import { newBreakTakenMessage, newUserMessage, type LhMessage } from "../src/core/native-messages.ts";

const NONE: BreakPrepFacts = {
	turnRunning: false,
	compactionRunning: false,
	jobsRunning: false,
	wakePending: false,
};

const suggestBreakPair = (callId: string, timestamp: number): LhMessage[] => [
	{
		id: `a_${callId}`,
		role: "assistant",
		content: [{ type: "toolCall", id: callId, name: "suggest_break", arguments: { requestedBy: "window" } }],
		stopReason: "toolUse",
		timestamp,
	} as never,
	{
		id: `r_${callId}`,
		role: "toolResult",
		toolCallId: callId,
		toolName: "suggest_break",
		content: [{ type: "text", text: "ok" }],
		details: { ok: true },
		isError: false,
		timestamp: timestamp + 1,
	} as never,
];

const assistantReply = (id: string, stopReason: "stop" | "toolUse" | "error" | "aborted", timestamp: number): LhMessage =>
	({
		id,
		role: "assistant",
		content: [{ type: "text", text: "Welcome back." }],
		stopReason,
		timestamp,
	}) as never;

describe("breakPrepStatus", () => {
	// plan 028 part 1: each fact alone -> preparing
	for (const fact of ["turnRunning", "compactionRunning", "jobsRunning", "wakePending"] as const) {
		it(`returns "preparing" when ${fact} is true`, () => {
			const messages: LhMessage[] = [
				{ ...newUserMessage("hi"), id: "u1", timestamp: 1000 },
				...suggestBreakPair("call_1", 2000),
				newBreakTakenMessage("call_1", 10, 3000),
			];
			assert.equal(breakPrepStatus(messages, "call_1", { ...NONE, [fact]: true }), "preparing");
		});
	}

	// plan 028 part 1: none + reply after take -> ready
	it("returns \"ready\" when no fact is true and a teacher reply was written after break-taken", () => {
		const messages: LhMessage[] = [
			{ ...newUserMessage("hi"), id: "u1", timestamp: 1000 },
			...suggestBreakPair("call_1", 2000),
			newBreakTakenMessage("call_1", 10, 3000),
			assistantReply("a_ret", "stop", 4000),
		];
		assert.equal(returnTurnWritten(messages, "call_1"), true);
		assert.equal(breakPrepStatus(messages, "call_1", NONE), "ready");
	});

	// plan 028 part 1: none + no reply -> failed
	it("returns \"failed\" when no fact is true and no reply was written after break-taken", () => {
		const messages: LhMessage[] = [
			{ ...newUserMessage("hi"), id: "u1", timestamp: 1000 },
			...suggestBreakPair("call_1", 2000),
			newBreakTakenMessage("call_1", 10, 3000),
		];
		assert.equal(returnTurnWritten(messages, "call_1"), false);
		assert.equal(breakPrepStatus(messages, "call_1", NONE), "failed");
	});

	// plan 028 part 1: a reply with stopReason error/aborted -> failed
	for (const stopReason of ["error", "aborted"] as const) {
		it(`returns "failed" when the reply after break-taken has stopReason "${stopReason}"`, () => {
			const messages: LhMessage[] = [
				{ ...newUserMessage("hi"), id: "u1", timestamp: 1000 },
				...suggestBreakPair("call_1", 2000),
				newBreakTakenMessage("call_1", 10, 3000),
				assistantReply(`a_${stopReason}`, stopReason, 4000),
			];
			assert.equal(returnTurnWritten(messages, "call_1"), false);
			assert.equal(breakPrepStatus(messages, "call_1", NONE), "failed");
		});
	}

	// plan 028 part 1: a reply before the take does not count
	it("does not count an assistant reply written before break-taken", () => {
		const messages: LhMessage[] = [
			{ ...newUserMessage("hi"), id: "u1", timestamp: 1000 },
			assistantReply("a_before", "stop", 1500),
			...suggestBreakPair("call_1", 2000),
			newBreakTakenMessage("call_1", 10, 3000),
		];
		assert.equal(returnTurnWritten(messages, "call_1"), false);
		assert.equal(breakPrepStatus(messages, "call_1", NONE), "failed");
	});

	// plan 028 part 1: reply must be after that break's break-taken marker
	it("does not count a reply from an earlier break toward a newer break-taken", () => {
		const messages: LhMessage[] = [
			{ ...newUserMessage("hi"), id: "u1", timestamp: 1000 },
			...suggestBreakPair("call_1", 2000),
			newBreakTakenMessage("call_1", 10, 3000),
			assistantReply("a_ret_1", "stop", 4000),
			...suggestBreakPair("call_2", 5000),
			newBreakTakenMessage("call_2", 10, 6000),
		];
		assert.equal(returnTurnWritten(messages, "call_2"), false);
		assert.equal(breakPrepStatus(messages, "call_2", NONE), "failed");
	});
});

describe("returnTurnWritten missing marker", () => {
	it("returns false when no matching break-taken marker exists even if assistant replies are present", () => {
		const messages: LhMessage[] = [
			{ ...newUserMessage("hi"), id: "u1", timestamp: 1000 },
			assistantReply("a_1", "stop", 2000),
			...suggestBreakPair("call_1", 3000),
			newBreakTakenMessage("call_1", 10, 4000),
			assistantReply("a_2", "stop", 5000),
		];
		assert.equal(returnTurnWritten(messages, "missing_call"), false);
		assert.equal(breakPrepStatus(messages, "missing_call", NONE), "failed");
	});
});
