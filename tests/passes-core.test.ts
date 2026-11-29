import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import {
	currentPass,
	currentPassMessages,
	newPassStartMessage,
	newPassStayMessage,
	overviewMisses,
	passOfferState,
	type PassKind,
} from "../src/core/passes.ts";
import { nativeInputCause, newUserMessage, type LhMessage } from "../src/core/native-messages.ts";
import { failedResponseAtEnd, retryableReply } from "../src/core/input-events.ts";
import { spanKeyOf } from "../src/server/unit-cut.ts";
import { projectView } from "../src/core/view.ts";
import type { ChatRecord } from "../src/core/contracts/chat.ts";
import type { QuestionAnswerData } from "../src/core/question-core.ts";

const assistantCall = (
	id: string,
	callId: string,
	name: string,
	args: Record<string, unknown> = {},
	stopReason: AssistantMessage["stopReason"] = "toolUse",
): LhMessage =>
	({
		id,
		role: "assistant",
		content: [{ type: "toolCall", id: callId, name, arguments: args }],
		stopReason,
		timestamp: 1,
	}) as never;

const toolResult = (
	id: string,
	toolCallId: string,
	toolName: string,
	details: unknown,
	isError = false,
): LhMessage & ToolResultMessage =>
	({
		id,
		role: "toolResult",
		toolCallId,
		toolName,
		content: [{ type: "text", text: "ok" }],
		details: details as ToolResultMessage["details"],
		isError,
		timestamp: 2,
	}) as never;

const quizDetails = (
	overrides: Partial<QuestionAnswerData>,
): QuestionAnswerData => ({
	kind: "quiz",
	questionText: "What is x?",
	dontKnow: false,
	answers: [{ label: "A", value: "a", index: 1 }],
	answeredAt: "2026-11-27T00:00:00.000Z",
	...overrides,
});

const explainDetails = (
	overrides: Partial<QuestionAnswerData>,
): QuestionAnswerData => ({
	kind: "explain",
	questionText: "Explain x.",
	dontKnow: false,
	answers: [],
	text: "Some explanation",
	answeredAt: "2026-11-27T00:00:00.000Z",
	...overrides,
});

describe("passes core", () => {
	// plan 024 part 1: newPassStartMessage(pass, now) creates a custom pass-start marker with the given pass and timestamp
	it("newPassStartMessage creates a pass-start marker for overview and detail passes", () => {
		const overview: PassKind = "overview";
		const detail: PassKind = "detail";
		const m1 = newPassStartMessage(overview, 1000);
		const m2 = newPassStartMessage(detail, 2000);
		assert.equal(m1.role, "custom");
		assert.equal(m1.customType, "pass-start");
		assert.equal(m1.timestamp, 1000);
		assert.ok(m1.id.length > 0);
		assert.equal(m2.customType, "pass-start");
		assert.equal(m2.timestamp, 2000);
		assert.equal(currentPass([m1]), "overview");
		assert.equal(currentPass([m1, m2]), "detail");
	});

	// plan 024 part 1: newPassStayMessage(toolCallId, now) creates a custom pass-stayed marker with customType pass-stayed and timestamp
	it("newPassStayMessage creates a pass-stayed marker", () => {
		const m = newPassStayMessage("call_1", 3000);
		assert.equal(m.role, "custom");
		assert.equal(m.customType, "pass-stayed");
		assert.equal(m.timestamp, 3000);
		assert.ok(m.id.length > 0);
	});

	// plan 024 part 1: currentPass returns null when no pass-start marker exists
	it("currentPass returns null when no pass-start marker exists", () => {
		assert.equal(currentPass([]), null);
		assert.equal(currentPass([newUserMessage("hi")]), null);
	});

	// plan 024 part 1: currentPass returns the pass of the newest pass-start marker
	it("currentPass returns the pass of the newest pass-start marker", () => {
		const msgs: LhMessage[] = [
			newPassStartMessage("overview", 100),
			newUserMessage("msg 1"),
			newPassStartMessage("detail", 200),
			newUserMessage("msg 2"),
		];
		assert.equal(currentPass(msgs), "detail");
	});

	// plan 024 part 1: currentPassMessages returns all messages when no pass-start marker exists
	it("currentPassMessages returns all messages when no pass-start marker exists", () => {
		assert.deepEqual(currentPassMessages([]), []);
		const u1 = newUserMessage("one");
		const u2 = newUserMessage("two");
		assert.deepEqual(currentPassMessages([u1, u2]), [u1, u2]);
	});

	// plan 024 part 1: currentPassMessages slices strictly after the newest pass-start marker
	it("currentPassMessages slices strictly after the newest pass-start marker", () => {
		const u1 = newUserMessage("before");
		const p1 = newPassStartMessage("overview", 100);
		const u2 = newUserMessage("in overview");
		const p2 = newPassStartMessage("detail", 200);
		const u3 = newUserMessage("in detail");
		assert.deepEqual(currentPassMessages([u1, p1, u2, p2, u3]), [u3]);
		assert.deepEqual(currentPassMessages([u1, p1, u2, p2]), []);
	});

	// plan 024 part 1: passOfferState returns null when there is no start_detail_pass call
	it("passOfferState returns null without start_detail_pass", () => {
		assert.equal(passOfferState([]), null);
		assert.equal(passOfferState([newUserMessage("hello")]), null);
	});

	// plan 024 part 1: passOfferState returns { toolCallId } for the newest ok start_detail_pass call
	it("passOfferState returns toolCallId for newest ok start_detail_pass", () => {
		const msgs: LhMessage[] = [
			assistantCall("a1", "c_old", "start_detail_pass"),
			toolResult("r1", "c_old", "start_detail_pass", { ok: true }),
			assistantCall("a2", "c_new", "start_detail_pass"),
			toolResult("r2", "c_new", "start_detail_pass", { ok: true }),
		];
		assert.deepEqual(passOfferState(msgs), { toolCallId: "c_new" });
	});

	// plan 024 part 1: passOfferState ignores errored, aborted, details.ok:false, or unanswered start_detail_pass calls
	it("passOfferState ignores errored, aborted, ok:false, and unanswered calls", () => {
		const msgs: LhMessage[] = [
			assistantCall("a1", "c_err", "start_detail_pass"),
			toolResult("r1", "c_err", "start_detail_pass", { ok: false }, true),
			assistantCall("a2", "c_refused", "start_detail_pass"),
			toolResult("r2", "c_refused", "start_detail_pass", { ok: false }, false),
			assistantCall("a3", "c_aborted", "start_detail_pass", {}, "aborted"),
			assistantCall("a4", "c_dangling", "start_detail_pass"),
		];
		assert.equal(passOfferState(msgs), null);
	});

	// plan 024 part 1: passOfferState returns null when a pass-start or pass-stayed marker follows the ok start_detail_pass call
	it("passOfferState returns null when pass-start or pass-stayed follows ok call", () => {
		const base: LhMessage[] = [
			assistantCall("a1", "c1", "start_detail_pass"),
			toolResult("r1", "c1", "start_detail_pass", { ok: true }),
		];
		assert.equal(passOfferState([...base, newPassStayMessage("c1", 100)]), null);
		assert.equal(passOfferState([...base, newPassStartMessage("detail", 100)]), null);
	});

	// plan 024 part 1: passOfferState returns the newer ok start_detail_pass call after an earlier pass-stayed
	it("passOfferState returns newer ok call after earlier pass-stayed", () => {
		const msgs: LhMessage[] = [
			assistantCall("a1", "c1", "start_detail_pass"),
			toolResult("r1", "c1", "start_detail_pass", { ok: true }),
			newPassStayMessage("c1", 100),
			assistantCall("a2", "c2", "start_detail_pass"),
			toolResult("r2", "c2", "start_detail_pass", { ok: true }),
		];
		assert.deepEqual(passOfferState(msgs), { toolCallId: "c2" });
	});

	// plan 024 part 1: overviewMisses returns an empty set when there is no overview pass
	it("overviewMisses returns empty set without an overview pass", () => {
		const msgs: LhMessage[] = [
			assistantCall("a1", "q1", "quiz", { nodeId: "n1" }),
			toolResult("r1", "q1", "quiz", quizDetails({ correct: false })),
		];
		assert.deepEqual(overviewMisses([]), new Set());
		assert.deepEqual(overviewMisses(msgs), new Set());
		assert.deepEqual(overviewMisses([newPassStartMessage("detail", 100), ...msgs]), new Set());
	});

	// plan 024 part 1: overviewMisses collects nodeIds whose quiz in the newest overview pass was wrong, didn't know, or skipped
	it("overviewMisses collects wrong, dontKnow, and skipped quiz nodeIds", () => {
		const msgs: LhMessage[] = [
			newPassStartMessage("overview", 100),
			assistantCall("a1", "q_wrong", "quiz", { nodeId: "n_wrong" }),
			toolResult("r1", "q_wrong", "quiz", quizDetails({ correct: false })),
			assistantCall("a2", "q_dk", "quiz", { nodeId: "n_dk" }),
			toolResult("r2", "q_dk", "quiz", quizDetails({ dontKnow: true })),
			assistantCall("a3", "q_skip", "quiz", { nodeId: "n_skip" }),
			toolResult("r3", "q_skip", "quiz", quizDetails({ dismissed: true })),
		];
		assert.deepEqual(overviewMisses(msgs), new Set(["n_wrong", "n_dk", "n_skip"]));
	});

	// plan 024 part 1: overviewMisses ignores right quiz answers and never counts explain answers
	it("overviewMisses ignores right quizzes and explain answers", () => {
		const msgs: LhMessage[] = [
			newPassStartMessage("overview", 100),
			assistantCall("a1", "q_right", "quiz", { nodeId: "n_right" }),
			toolResult("r1", "q_right", "quiz", quizDetails({ correct: true })),
			assistantCall("a2", "e_dk", "explain", { nodeId: "n_explain_dk" }),
			toolResult("r2", "e_dk", "explain", explainDetails({ dontKnow: true })),
			assistantCall("a3", "e_skip", "explain", { nodeId: "n_explain_skip" }),
			toolResult("r3", "e_skip", "explain", explainDetails({ dismissed: true })),
		];
		assert.deepEqual(overviewMisses(msgs), new Set());
	});

	// plan 024 part 1: overviewMisses scopes to the newest overview pass and ignores quizzes in earlier overview passes or in a later detail pass
	it("overviewMisses scopes to newest overview pass only", () => {
		const msgs: LhMessage[] = [
			newPassStartMessage("overview", 100),
			assistantCall("a1", "q_old", "quiz", { nodeId: "n_old" }),
			toolResult("r1", "q_old", "quiz", quizDetails({ correct: false })),
			newPassStartMessage("overview", 200),
			assistantCall("a2", "q_cur", "quiz", { nodeId: "n_cur" }),
			toolResult("r2", "q_cur", "quiz", quizDetails({ correct: false })),
			newPassStartMessage("detail", 300),
			assistantCall("a3", "q_det", "quiz", { nodeId: "n_detail" }),
			toolResult("r3", "q_det", "quiz", quizDetails({ correct: false })),
		];
		assert.deepEqual(overviewMisses(msgs), new Set(["n_cur"]));
	});

	// plan 024 part 1: pass-start and pass-stayed markers have neutral input cause
	it("pass-start and pass-stayed have neutral input cause", () => {
		assert.equal(nativeInputCause(newPassStartMessage("overview", 100), []), "neutral");
		assert.equal(nativeInputCause(newPassStayMessage("c1", 200), []), "neutral");
	});

	// plan 024 part 1: failedResponseAtEnd skips trailing pass-start and pass-stayed markers
	it("failedResponseAtEnd skips trailing pass-start and pass-stayed markers", () => {
		const failed = {
			id: "a_err",
			role: "assistant",
			content: [{ type: "text", text: "" }],
			stopReason: "error",
			errorMessage: "boom",
			timestamp: 100,
		} as never as LhMessage;
		assert.equal(failedResponseAtEnd([failed, newPassStartMessage("detail", 200)])?.id, "a_err");
		assert.equal(failedResponseAtEnd([failed, newPassStayMessage("c1", 200)])?.id, "a_err");
	});

	// plan 024 part 1: unit-cut withoutMarkers excludes pass-start and pass-stayed from the span key
	it("spanKeyOf excludes pass-start and pass-stayed markers", () => {
		const u = newUserMessage("hello");
		const start = newPassStartMessage("detail", 100);
		const stay = newPassStayMessage("c1", 200);
		assert.equal(spanKeyOf([u, start, stay], 0, 3, null), spanKeyOf([u], 0, 1, null));
	});

	// plan 024 part 1: retry lists skip pass-start and pass-stayed markers
	it("retryableReply skips trailing pass-start and pass-stayed markers", () => {
		const user = newUserMessage("question");
		const reply = {
			id: "a_ok",
			role: "assistant",
			content: [{ type: "text", text: "answer" }],
			stopReason: "stop",
			timestamp: 100,
		} as never as LhMessage;
		assert.deepEqual(retryableReply([user, reply, newPassStartMessage("detail", 200)]), ["a_ok"]);
		assert.deepEqual(retryableReply([user, reply, newPassStayMessage("c1", 200)]), ["a_ok"]);
	});

	// plan 024 part 1: view.ts renders pass-start as a divider part and omits pass-stayed
	it("projectView renders pass-start as divider part and omits pass-stayed", () => {
		const start = newPassStartMessage("detail", 100);
		const stay = newPassStayMessage("c1", 200);
		const view = projectView([start, stay]);
		assert.equal(view.length, 1);
		assert.equal(view[0]!.id, start.id);
		assert.equal(view[0]!.parts.length, 1);
		assert.ok(view[0]!.parts[0]!.type.startsWith("data-"));
	});

	// plan 024 part 1: ChatRecord accepts optional teachingStyle "overview-first"
	it("ChatRecord accepts teachingStyle overview-first", () => {
		const record: ChatRecord = {
			id: "chat_1",
			title: "Test",
			createdAt: "2026-11-27T00:00:00.000Z",
			updatedAt: "2026-11-27T00:00:00.000Z",
			messages: [],
			teachingStyle: "overview-first",
		};
		assert.equal(record.teachingStyle, "overview-first");
	});
});
