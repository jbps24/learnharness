import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { breakState, breakTimings } from "../src/core/breaks.ts";
import {
	ChatInputError,
	inputAppends,
	KEEP_GOING_NOTE_TEXT,
	parseChatInput,
} from "../src/core/input-events.ts";
import {
	newBreakTakenMessage,
	newUserMessage,
	toLlmMessages,
	type LhMarkerMessage,
	type LhMessage,
} from "../src/core/native-messages.ts";
import { BREAK_DEFAULTS } from "../src/core/settings.ts";

const MIN = 60_000;
const TIMINGS = breakTimings(BREAK_DEFAULTS);
const EXPECTED_KEEP_GOING_NOTE_TEXT =
	"[Session note] The learner chose to keep going instead of taking the break. Continue teaching from where you stopped. Don't mention the break.";

function plainPendingOffer(callId: string, startMs: number, now: number): LhMessage[] {
	return [
		{ ...newUserMessage("hi"), id: "u1", timestamp: startMs },
		{
			id: `a_${callId}`,
			role: "assistant",
			content: [{ type: "toolCall", id: callId, name: "suggest_break", arguments: { requestedBy: "window" } }],
			stopReason: "toolUse",
			timestamp: now - 1000,
		} as never,
		{
			id: `r_${callId}`,
			role: "toolResult",
			toolCallId: callId,
			toolName: "suggest_break",
			content: [{ type: "text", text: "ok" }],
			details: { ok: true },
			isError: false,
			timestamp: now - 500,
		} as never,
	];
}

function oneMorePendingOffer(callId: string, startMs: number, now: number): LhMessage[] {
	return [
		{ ...newUserMessage("hi"), id: "u1", timestamp: startMs },
		{
			id: `a_${callId}`,
			role: "assistant",
			content: [{ type: "toolCall", id: callId, name: "suggest_break", arguments: { requestedBy: "window", oneMoreQuestion: true } }],
			stopReason: "toolUse",
			timestamp: now - 1000,
		} as never,
		{
			id: `r_${callId}`,
			role: "toolResult",
			toolCallId: callId,
			toolName: "suggest_break",
			content: [{ type: "text", text: "ok" }],
			details: { ok: true, requestedBy: "window", oneMoreQuestion: true },
			isError: false,
			timestamp: now - 500,
		} as never,
	];
}

describe("break-skip input", () => {
	// plan 036 part 1: parsing { type: "break-skip" } without toolCallId or with "" throws ChatInputError("break-skip input requires toolCallId")
	it("throws ChatInputError when toolCallId is missing or empty, and parses valid break-skip input", () => {
		assert.throws(
			() => parseChatInput({ type: "break-skip" }),
			(err: unknown) => err instanceof ChatInputError && err.message === "break-skip input requires toolCallId",
		);
		assert.throws(
			() => parseChatInput({ type: "break-skip", toolCallId: "" }),
			(err: unknown) => err instanceof ChatInputError && err.message === "break-skip input requires toolCallId",
		);
		assert.deepEqual(
			parseChatInput({ type: "break-skip", toolCallId: "call_1" }),
			{ type: "break-skip", toolCallId: "call_1" },
		);
	});

	// plan 036 part 1: no pending offer, a wrong toolCallId, or an offer already taken -> ChatInputError("No break offer is open.")
	it("throws ChatInputError when no break offer is pending, toolCallId is wrong, or offer is already taken", () => {
		const now = 100 * MIN;
		assert.throws(
			() => inputAppends({ messages: [{ ...newUserMessage("hi"), id: "u1", timestamp: now - MIN }] }, { type: "break-skip", toolCallId: "call_1" }, now, BREAK_DEFAULTS),
			(err: unknown) => err instanceof ChatInputError && err.message === "No break offer is open.",
		);

		const pending = plainPendingOffer("call_real", now - 45 * MIN, now);
		assert.throws(
			() => inputAppends({ messages: pending }, { type: "break-skip", toolCallId: "call_wrong" }, now, BREAK_DEFAULTS),
			(err: unknown) => err instanceof ChatInputError && err.message === "No break offer is open.",
		);

		const taken = [...pending, newBreakTakenMessage("call_real", BREAK_DEFAULTS.lengthMinutes, now - 100)];
		assert.throws(
			() => inputAppends({ messages: taken }, { type: "break-skip", toolCallId: "call_real" }, now, BREAK_DEFAULTS),
			(err: unknown) => err instanceof ChatInputError && err.message === "No break offer is open.",
		);
	});

	// plan 036 part 1: a pending offer whose suggest_break call has oneMoreQuestion: true -> ChatInputError("No break offer is open.")
	it("throws ChatInputError when the pending offer has oneMoreQuestion: true", () => {
		const now = 100 * MIN;
		const oneMore = oneMorePendingOffer("call_om", now - 45 * MIN, now);
		assert.throws(
			() => inputAppends({ messages: oneMore }, { type: "break-skip", toolCallId: "call_om" }, now, BREAK_DEFAULTS),
			(err: unknown) => err instanceof ChatInputError && err.message === "No break offer is open.",
		);
	});

	// plan 036 part 1: pending plain offer appends break-skipped (no oneMoreQuestion: true) and break-note (kind: "keep-going", content === KEEP_GOING_NOTE_TEXT), both at now
	it("appends break-skipped and keep-going break-note at now for a pending plain offer", () => {
		assert.equal(KEEP_GOING_NOTE_TEXT, EXPECTED_KEEP_GOING_NOTE_TEXT);
		const now = 100 * MIN;
		const messages = plainPendingOffer("call_plain", now - 45 * MIN, now);
		const appends = inputAppends({ messages }, { type: "break-skip", toolCallId: "call_plain" }, now, BREAK_DEFAULTS);

		assert.equal(appends.length, 2);
		const skipped = appends[0] as LhMarkerMessage;
		assert.equal(skipped.role, "custom");
		assert.equal(skipped.customType, "break-skipped");
		assert.equal((skipped.details as { toolCallId?: unknown }).toolCallId, "call_plain");
		assert.notEqual((skipped.details as { oneMoreQuestion?: unknown }).oneMoreQuestion, true);
		assert.equal(skipped.timestamp, now);

		const note = appends[1] as LhMarkerMessage;
		assert.equal(note.role, "custom");
		assert.equal(note.customType, "break-note");
		assert.equal((note.details as { kind?: unknown }).kind, "keep-going");
		assert.equal(note.content, KEEP_GOING_NOTE_TEXT);
		assert.equal(note.display, false);
		assert.equal(note.timestamp, now);
	});

	// plan 036 part 1: after appends, breakState(...).latest.outcome === "skipped", skipsInRow increments by 1, and nextOpenAtMs equals learning time at skip + 20 min
	it("updates breakState outcome to skipped, increments skipsInRow, and sets nextOpenAtMs to learning time + 20 min", () => {
		const startMs = 55 * MIN;
		const now = 100 * MIN;
		const learningMsAtSkip = now - startMs;
		const messages = plainPendingOffer("call_state", startMs, now);

		const before = breakState(messages, undefined, TIMINGS, true, now);
		const appends = inputAppends({ messages }, { type: "break-skip", toolCallId: "call_state" }, now, BREAK_DEFAULTS);
		const after = breakState([...messages, ...appends], undefined, TIMINGS, true, now);

		assert.equal(after.latest?.outcome, "skipped");
		assert.equal(after.skipsInRow, before.skipsInRow + 1);
		assert.equal(after.nextOpenAtMs, learningMsAtSkip + 20 * MIN);
	});

	// plan 036 part 1: toLlmMessages of the result carries the keep-going note as user text and drops the break-skipped marker
	it("toLlmMessages carries the keep-going note as user text and drops the break-skipped marker", () => {
		const now = 100 * MIN;
		const messages = plainPendingOffer("call_llm", now - 45 * MIN, now);
		const appends = inputAppends({ messages }, { type: "break-skip", toolCallId: "call_llm" }, now, BREAK_DEFAULTS);
		const llmMessages = toLlmMessages([...messages, ...appends]);

		assert.equal(llmMessages.some((m) => (m as { customType?: string }).customType === "break-skipped"), false);
		const last = llmMessages.at(-1);
		assert.equal(last?.role, "user");
		const text = typeof last?.content === "string"
			? last.content
			: last?.content.filter((b): b is { type: "text"; text: string } => b.type === "text").map((b) => b.text).join("");
		assert.equal(text, KEEP_GOING_NOTE_TEXT);
	});
});
