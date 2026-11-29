import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ChatInputError, inputAppends, parseChatInput } from "../src/core/input-events.ts";
import { newUserMessage, type LhMarkerMessage, type LhMessage } from "../src/core/native-messages.ts";
import { newPassStayMessage } from "../src/core/passes.ts";

function probeDoneMessages(): LhMessage[] {
	return [
		{
			id: "a_pd",
			role: "assistant",
			content: [{ type: "toolCall", id: "call_pd", name: "probe_done", arguments: {} }],
			stopReason: "toolUse",
			timestamp: 1000,
		} as unknown as LhMessage,
		{
			id: "r_pd",
			role: "toolResult",
			toolCallId: "call_pd",
			toolName: "probe_done",
			content: [{ type: "text", text: "ok" }],
			details: { ok: true },
			isError: false,
			timestamp: 1001,
		} as unknown as LhMessage,
	];
}

function teachPhaseMessages(): LhMessage[] {
	return [
		{ ...newUserMessage("hi"), id: "u1", timestamp: 500 },
		...probeDoneMessages(),
		{
			id: "a_q1",
			role: "assistant",
			content: [{ type: "toolCall", id: "call_q1", name: "quiz", arguments: { nodeId: "n1", stem: "Q1" } }],
			stopReason: "toolUse",
			timestamp: 2000,
		} as unknown as LhMessage,
		{
			id: "r_q1",
			role: "toolResult",
			toolCallId: "call_q1",
			toolName: "quiz",
			content: [{ type: "text", text: "ok" }],
			details: { kind: "quiz", questionText: "Q1", dontKnow: false, answers: [], answeredAt: "2026-11-27T00:00:00.000Z" },
			isError: false,
			timestamp: 2001,
		} as unknown as LhMessage,
	];
}

function detailOfferMessages(callId: string): LhMessage[] {
	return [
		...teachPhaseMessages(),
		{
			id: `a_${callId}`,
			role: "assistant",
			content: [{ type: "toolCall", id: callId, name: "start_detail_pass", arguments: {} }],
			stopReason: "toolUse",
			timestamp: 3000,
		} as unknown as LhMessage,
		{
			id: `r_${callId}`,
			role: "toolResult",
			toolCallId: callId,
			toolName: "start_detail_pass",
			content: [{ type: "text", text: "ok" }],
			details: { ok: true },
			isError: false,
			timestamp: 3001,
		} as unknown as LhMessage,
	];
}

describe("pass-start ChatInput", () => {
	// plan 024 part 4: parseChatInput accepts { type: "pass-start"; pass: "overview" }
	it("parses pass-start overview", () => {
		assert.deepEqual(parseChatInput({ type: "pass-start", pass: "overview" }), {
			type: "pass-start",
			pass: "overview",
		});
	});

	// plan 024 part 4: parseChatInput accepts { type: "pass-start"; pass: "detail"; toolCallId }
	it("parses pass-start detail with toolCallId", () => {
		assert.deepEqual(parseChatInput({ type: "pass-start", pass: "detail", toolCallId: "call_detail" }), {
			type: "pass-start",
			pass: "detail",
			toolCallId: "call_detail",
		});
	});

	// plan 024 part 4: pass-start detail requires toolCallId
	it("rejects pass-start detail without a valid toolCallId", () => {
		assert.throws(() => parseChatInput({ type: "pass-start", pass: "detail" }), ChatInputError);
		assert.throws(() => parseChatInput({ type: "pass-start", pass: "detail", toolCallId: "" }), ChatInputError);
	});

	// plan 024 part 4: pass-start rejects unknown pass values
	it("rejects pass-start with an unknown pass", () => {
		assert.throws(() => parseChatInput({ type: "pass-start", pass: "exam" }), ChatInputError);
	});

	// plan 024 part 4: overview appends the pass-start marker in teaching phase, kind teach, no open question/offer
	it("appends pass-start overview marker in teaching phase for a teach session", () => {
		const now = 12345;
		const appends = inputAppends({ messages: teachPhaseMessages() }, { type: "pass-start", pass: "overview" }, now);
		assert.equal(appends.length, 1);
		const marker = appends[0] as LhMarkerMessage;
		assert.equal(marker.role, "custom");
		assert.equal(marker.customType, "pass-start");
		assert.equal(marker.display, true);
		assert.equal(marker.content, "[Session note] The overview pass starts now, at the first node of unit 1.");
		assert.deepEqual(marker.details, { pass: "overview" });
		assert.equal(marker.timestamp, now);
	});

	// plan 024 part 4: overview requires the teaching phase (rejects probe phase)
	it("rejects pass-start overview in probe phase", () => {
		assert.throws(
			() => inputAppends({ messages: [{ ...newUserMessage("hi"), id: "u1", timestamp: 500 }] }, { type: "pass-start", pass: "overview" }),
			ChatInputError,
		);
	});

	// plan 024 part 4: overview requires the teaching phase (rejects plan phase)
	it("rejects pass-start overview in plan phase", () => {
		assert.throws(
			() => inputAppends({ messages: [{ ...newUserMessage("hi"), id: "u1", timestamp: 500 }, ...probeDoneMessages()] }, { type: "pass-start", pass: "overview" }),
			ChatInputError,
		);
	});

	// plan 024 part 4: overview requires kind teach (rejects practice)
	it("rejects pass-start overview for practice sessions", () => {
		assert.throws(
			() => inputAppends({ kind: "practice", messages: teachPhaseMessages() }, { type: "pass-start", pass: "overview" }),
			ChatInputError,
		);
	});

	// plan 024 part 4: overview requires no open native question
	it("rejects pass-start overview when a native question is open", () => {
		const openQuestion: LhMessage[] = [
			...teachPhaseMessages(),
			{
				id: "a_open_q",
				role: "assistant",
				content: [{ type: "toolCall", id: "call_open_q", name: "quiz", arguments: { nodeId: "n2", stem: "Q2" } }],
				stopReason: "toolUse",
				timestamp: 3000,
			} as unknown as LhMessage,
		];
		assert.throws(
			() => inputAppends({ messages: openQuestion }, { type: "pass-start", pass: "overview" }),
			ChatInputError,
		);
	});

	// plan 024 part 4: overview requires no open plugin question
	it("rejects pass-start overview when a plugin question is open", () => {
		const openPluginQ: LhMessage[] = [
			...teachPhaseMessages(),
			{
				id: "a_pq",
				role: "assistant",
				content: [{ type: "toolCall", id: "call_pq", name: "plugin_question", arguments: {} }],
				lhQuestions: "unreadable",
				stopReason: "toolUse",
				timestamp: 3000,
			} as unknown as LhMessage,
		];
		assert.throws(
			() => inputAppends({ messages: openPluginQ }, { type: "pass-start", pass: "overview" }),
			ChatInputError,
		);
	});

	// plan 024 part 4: overview requires no open offer
	it("rejects pass-start overview when a detail-pass offer is open", () => {
		assert.throws(
			() => inputAppends({ messages: detailOfferMessages("call_offer") }, { type: "pass-start", pass: "overview" }),
			ChatInputError,
		);
	});

	// plan 024 part 4: detail appends the pass-start marker when an open offer with that id exists
	it("appends pass-start detail marker when an open offer matches toolCallId", () => {
		const now = 23456;
		const appends = inputAppends(
			{ messages: detailOfferMessages("call_offer_1") },
			{ type: "pass-start", pass: "detail", toolCallId: "call_offer_1" },
			now,
		);
		assert.equal(appends.length, 1);
		const marker = appends[0] as LhMarkerMessage;
		assert.equal(marker.role, "custom");
		assert.equal(marker.customType, "pass-start");
		assert.equal(marker.display, true);
		assert.equal(marker.content, "[Session note] The detail pass starts now, at the first node of unit 1.");
		assert.deepEqual(marker.details, { pass: "detail" });
		assert.equal(marker.timestamp, now);
	});

	// plan 024 part 4: detail variant requires an open offer
	it("rejects pass-start detail when no offer is open", () => {
		assert.throws(
			() => inputAppends({ messages: teachPhaseMessages() }, { type: "pass-start", pass: "detail", toolCallId: "call_missing" }),
			ChatInputError,
		);
	});

	// plan 024 part 4: detail variant requires an open offer with that id
	it("rejects pass-start detail when toolCallId does not match the open offer", () => {
		assert.throws(
			() => inputAppends({ messages: detailOfferMessages("call_real") }, { type: "pass-start", pass: "detail", toolCallId: "call_wrong" }),
			ChatInputError,
		);
	});

	// plan 024 part 4: detail variant rejects an offer already answered by pass-stayed
	it("rejects pass-start detail when the offer was already answered by pass-stayed", () => {
		const stayed = [...detailOfferMessages("call_stayed"), newPassStayMessage("call_stayed", 4000)];
		assert.throws(
			() => inputAppends({ messages: stayed }, { type: "pass-start", pass: "detail", toolCallId: "call_stayed" }),
			ChatInputError,
		);
	});
});
