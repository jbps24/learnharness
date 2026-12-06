import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { breakNotesFor, breakState, breakTimings, learningClock, learningMinutes, windowNoteText } from "../src/core/breaks.ts";
import { newClockResetMessage } from "../src/core/index.ts";
import { nativeInputCause, newBreakNoteMessage, toLlmMessages, type LhMessage } from "../src/core/native-messages.ts";
import { projectView } from "../src/core/view.ts";
import { spanKeyOf } from "../src/server/unit-cut.ts";

const MIN = 60_000;
const T0 = 1_700_000_000_000;

function userMsg(id: string, text: string, timestamp: number): LhMessage {
	return { id, role: "user", content: text, timestamp };
}

function assistantMsg(id: string, text: string, timestamp: number): LhMessage {
	return {
		id,
		role: "assistant",
		content: [{ type: "text", text }],
		api: "faux",
		provider: "faux",
		model: "faux",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp,
	};
}

function probeDonePair(idPrefix: string, timestamp: number): LhMessage[] {
	const callId = `call_probe_${idPrefix}`;
	return [
		{
			id: `a_${idPrefix}`,
			role: "assistant",
			content: [{ type: "toolCall", id: callId, name: "probe_done", arguments: {} }],
			api: "faux",
			provider: "faux",
			model: "faux",
			usage: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "toolUse",
			timestamp,
		},
		{
			id: `r_${idPrefix}`,
			role: "toolResult",
			toolCallId: callId,
			toolName: "probe_done",
			content: [{ type: "text", text: "ok" }],
			details: { ok: true },
			isError: false,
			timestamp: timestamp + 100,
		},
	];
}

function suggestBreakPair(callId: string, timestamp: number): LhMessage[] {
	return [
		{
			id: `a_${callId}`,
			role: "assistant",
			content: [{ type: "toolCall", id: callId, name: "suggest_break", arguments: { requestedBy: "window" } }],
			api: "faux",
			provider: "faux",
			model: "faux",
			usage: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "toolUse",
			timestamp,
		},
		{
			id: `r_${callId}`,
			role: "toolResult",
			toolCallId: callId,
			toolName: "suggest_break",
			content: [{ type: "text", text: "ok" }],
			details: { ok: true },
			isError: false,
			timestamp: timestamp + 100,
		},
	];
}

describe("clock-reset marker", () => {
	// plan 045 part 1: newClockResetMessage(123) has the LhMarkerMessage shape
	it("newClockResetMessage(123) has the expected marker shape", () => {
		const m = newClockResetMessage(123);
		assert.equal(typeof m.id, "string");
		assert.ok(m.id.length > 0);
		assert.equal(m.role, "custom");
		assert.equal(m.customType, "clock-reset");
		assert.equal(m.content, "");
		assert.equal(m.display, false);
		assert.deepEqual(m.details, {});
		assert.equal(m.timestamp, 123);
	});

	// plan 045 part 1: nativeInputCause of the marker is "neutral"
	it("nativeInputCause classifies clock-reset as neutral", () => {
		const m = newClockResetMessage(T0);
		assert.equal(nativeInputCause(m, []), "neutral");
	});

	// plan 045 part 1: model projection skips clock-reset always
	it("toLlmMessages omits the clock-reset marker", () => {
		const messages: LhMessage[] = [
			userMsg("u1", "Hello", T0),
			assistantMsg("a1", "Hi there", T0 + 1000),
			newClockResetMessage(T0 + 2000),
		];
		const projected = toLlmMessages(messages);
		assert.equal(projected.length, 2);
		assert.deepEqual(
			projected.map((m) => m.role),
			["user", "assistant"],
		);
	});

	// plan 045 part 1: src/core/view.ts renders nothing for clock-reset
	it("projectView renders nothing for a clock-reset marker", () => {
		const messages: LhMessage[] = [
			userMsg("u1", "Hello", T0),
			assistantMsg("a1", "Hi there", T0 + 1000),
			newClockResetMessage(T0 + 2000),
		];
		const view = projectView(messages);
		assert.equal(view.length, 2);
		assert.deepEqual(
			view.map((m) => m.id),
			["u1", "a1"],
		);
	});

	// plan 045 part 1: learningClock restarts at clock-reset timestamp
	it("learningClock restarts learningMs and startedAt at clock-reset", () => {
		const timings = breakTimings({ intervalMinutes: 45, lengthMinutes: 10, resetMinutes: 60 });
		const resetAt = T0 + 30 * MIN;
		const messages: LhMessage[] = [
			userMsg("u1", "Hello", T0),
			assistantMsg("a1", "Hi", T0 + 1000),
			newClockResetMessage(resetAt),
		];

		const atReset = learningClock(messages, undefined, timings, resetAt);
		assert.equal(learningMinutes(atReset), 0);

		const oneMinLater = learningClock(messages, undefined, timings, resetAt + MIN);
		assert.equal(oneMinLater.learningMs, 60_000);
		assert.equal(oneMinLater.startedAt, resetAt);
	});

	// plan 045 part 1: break schedule restarts on clock-reset (next window one full interval after reset)
	it("breakNotesFor defers the window until one full interval after clock-reset", () => {
		const timings = breakTimings({ intervalMinutes: 45, lengthMinutes: 10, resetMinutes: 15 });
		const resetAt = T0 + 40 * MIN;
		const beforeReset: LhMessage[] = [
			userMsg("u1", "Start", T0),
			...probeDonePair("p1", T0 + 1000),
			userMsg("u2", "Step 2", T0 + 12 * MIN),
			assistantMsg("a2", "Reply 2", T0 + 12 * MIN + 1000),
			userMsg("u3", "Step 3", T0 + 24 * MIN),
			assistantMsg("a3", "Reply 3", T0 + 24 * MIN + 1000),
			userMsg("u4", "Step 4", T0 + 36 * MIN),
			assistantMsg("a4", "Reply 4", T0 + 36 * MIN + 1000),
			newClockResetMessage(resetAt),
			userMsg("u5", "After reset 1", T0 + 45 * MIN),
			assistantMsg("a5", "Reply 5", T0 + 45 * MIN + 1000),
		];

		const notesAt50 = breakNotesFor(beforeReset, undefined, timings, true, T0 + 50 * MIN);
		assert.equal(
			notesAt50.some((n) => (n.details as { kind?: string } | null)?.kind === "window"),
			false,
		);

		const continued: LhMessage[] = [
			...beforeReset,
			userMsg("u6", "After reset 2", T0 + 57 * MIN),
			assistantMsg("a6", "Reply 6", T0 + 57 * MIN + 1000),
			userMsg("u7", "After reset 3", T0 + 69 * MIN),
			assistantMsg("a7", "Reply 7", T0 + 69 * MIN + 1000),
			userMsg("u8", "After reset 4", T0 + 81 * MIN),
			assistantMsg("a8", "Reply 8", T0 + 81 * MIN + 1000),
		];

		const notesAt85 = breakNotesFor(continued, undefined, timings, true, resetAt + 45 * MIN);
		assert.equal(
			notesAt85.some((n) => (n.details as { kind?: string } | null)?.kind === "window"),
			true,
		);
	});

	// plan 045 part 1: open window followed by reset clears window to null and skipsInRow to 0
	it("clears an open break window and resets skipsInRow on clock-reset", () => {
		const timings = breakTimings({ intervalMinutes: 45, lengthMinutes: 10, resetMinutes: 15 });
		const messages: LhMessage[] = [
			userMsg("u1", "Start", T0),
			assistantMsg("a1", "Reply", T0 + 1000),
			newBreakNoteMessage("window", windowNoteText(timings), undefined, T0 + 45 * MIN),
			newClockResetMessage(T0 + 46 * MIN),
		];
		const state = breakState(messages, undefined, timings, true, T0 + 47 * MIN);
		assert.equal(state.window, null);
		assert.equal(state.skipsInRow, 0);
	});

	// plan 045 part 1: pending suggestion followed by reset keeps latest.outcome === "pending"
	it("preserves a pending break suggestion across clock-reset", () => {
		const timings = breakTimings({ intervalMinutes: 45, lengthMinutes: 10, resetMinutes: 15 });
		const messages: LhMessage[] = [
			userMsg("u1", "Start", T0),
			...suggestBreakPair("call_brk_1", T0 + 45 * MIN),
			newClockResetMessage(T0 + 46 * MIN),
		];
		const state = breakState(messages, undefined, timings, true, T0 + 47 * MIN);
		assert.equal(state.latest?.outcome, "pending");
	});

	// plan 045 part 1: unit-cut withoutMarkers excludes clock-reset (seen through spanKeyOf, which joins non-marker ids)
	it("leaves the clock-reset marker out of a unit-cut span key", () => {
		const marker = newClockResetMessage(T0 + 5 * MIN);
		const messages: LhMessage[] = [userMsg("u1", "Hi", T0), assistantMsg("a1", "Hello", T0 + MIN), marker];
		assert.equal(spanKeyOf(messages, 0, messages.length), "|u1|a1");
	});

	it("stamps the marker with the current time by default", () => {
		const before = Date.now();
		const marker = newClockResetMessage();
		const after = Date.now();
		assert.ok(marker.timestamp >= before && marker.timestamp <= after);
	});
});
