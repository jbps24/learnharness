import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { describe, it } from "node:test";
import type { AssistantMessage, ToolCall, ToolResultMessage, UserMessage } from "@earendil-works/pi-ai";
import { breakState, breakTimings, learnerActivityTimes, learningClock } from "../src/core/breaks.ts";
import type { SideChatThread } from "../src/core/contracts/chat.ts";
import { copyImmutableData } from "../src/core/immutable-data.ts";
import {
	inputCausesOf,
	nativeInputCause,
	type LhMarkerMessage,
	type LhMessage,
} from "../src/core/native-messages.ts";
import type { PluginQuestionSnapshot } from "../src/core/plugin-questions.ts";

const ZERO_USAGE = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

let seq = 0;
function nextId(prefix: string): string {
	return `${prefix}_${++seq}`;
}

function userMsg(text: string, timestamp: number): LhMessage & UserMessage {
	return { id: nextId("u"), role: "user", content: text, timestamp };
}

function assistantTextMsg(text: string, timestamp: number): LhMessage & AssistantMessage {
	return {
		id: nextId("a"),
		role: "assistant",
		content: [{ type: "text", text }],
		api: "anthropic-messages",
		provider: "anthropic",
		model: "claude-sonnet-4-5",
		usage: ZERO_USAGE,
		stopReason: "stop",
		timestamp,
	};
}

function assistantToolMsg(
	calls: Array<{ id: string; name: string; arguments: ToolCall["arguments"] }>,
	timestamp: number,
	extra?: Partial<LhMessage & AssistantMessage>,
): LhMessage & AssistantMessage {
	return {
		id: nextId("a"),
		role: "assistant",
		content: calls.map((c) => ({ type: "toolCall" as const, id: c.id, name: c.name, arguments: c.arguments })),
		api: "anthropic-messages",
		provider: "anthropic",
		model: "claude-sonnet-4-5",
		usage: ZERO_USAGE,
		stopReason: "toolUse",
		timestamp,
		...extra,
	};
}

function markerMsg(customType: string, timestamp: number, details: unknown = {}): LhMarkerMessage {
	return {
		id: nextId("m"),
		role: "custom",
		customType: customType as LhMarkerMessage["customType"],
		content: "",
		display: true,
		details,
		timestamp,
	};
}

function toolResultMsg(
	toolCallId: string,
	toolName: string,
	details: unknown,
	timestamp: number,
	extra?: Partial<LhMessage & ToolResultMessage>,
): LhMessage & ToolResultMessage {
	return {
		id: nextId("tr"),
		role: "toolResult",
		toolCallId,
		toolName,
		content: [{ type: "text", text: "ok" }],
		details: details as ToolResultMessage["details"],
		isError: false,
		timestamp,
		...extra,
	};
}

function validQuizDetails(answeredAt = "2026-12-01T08:00:00.000Z") {
	return {
		kind: "quiz",
		questionText: "What is 2 + 2?",
		dontKnow: false,
		answers: [{ label: "4", value: "4", index: 1 }],
		answeredAt,
	};
}

function validQuizArgs() {
	return {
		question: "What is 2 + 2?",
		options: [{ label: "4" }, { label: "5" }],
		correctAnswer: "4",
	};
}

function differentialCheck(transcript: readonly LhMessage[]) {
	const expected = transcript.map((m, i) =>
		nativeInputCause(m, m.role === "toolResult" ? transcript.slice(0, i) : transcript),
	);
	assert.deepEqual(inputCausesOf(transcript), expected);
	return expected;
}

const LISTED_CUSTOM_TYPES: readonly LhMarkerMessage["customType"][] = [
	"probe-handoff",
	"subagent-steer",
	"subagent-abort",
	"practice-thinking",
	"plugin-problem-submission",
	"practice-next",
	"break-taken",
	"break-skipped",
	"break-ended",
	"graph-context",
	"plan-block",
	"problem-dismissed",
	"compaction",
	"compaction-skipped",
	"side-question",
	"side-question-told",
	"lesson-record",
	"units-note",
	"break-note",
	"course-files",
	"course-method",
	"course-update",
	"exam-pattern",
	"exam-focus",
	"reference",
	"pass-start",
	"pass-stayed",
];

function buildPluginQuestionTranscript(): LhMessage[] {
	const assistantId = "asst_pq_1";
	const occurrence = {
		messageId: assistantId,
		contentIndex: 0,
		toolCallId: "call_pq_1",
		toolName: "pq_quiz",
	};
	const snapshot: PluginQuestionSnapshot = {
		protocolVersion: 1,
		pluginId: "demo-plugin",
		typeId: "demo-type",
		label: "Demo",
		variant: "teach",
		questionId: "q_pq_1",
		occurrence,
		contractVersion: 1,
		input: { type: "check", nodeId: "n1", question: "Q?", payload: { prompt: "x" } },
		questionSchema: { type: "object", properties: { prompt: { type: "string" } }, required: ["prompt"] },
		answerSchema: { type: "object", properties: { value: { type: "string" } }, required: ["value"] },
		showThinking: false,
		requiresAnswerRefinement: false,
	};
	const posed = assistantToolMsg(
		[{ id: "call_pq_1", name: "pq_quiz", arguments: { question: "Q?", payload: { prompt: "x" }, type: "check", nodeId: "n1" } }],
		1000,
		{ id: assistantId, lhQuestions: { "0": snapshot } },
	);
	const answer = toolResultMsg(
		"call_pq_1",
		"pq_quiz",
		{
			kind: "plugin-question",
			questionId: "q_pq_1",
			pluginId: "demo-plugin",
			typeId: "demo-type",
			contractVersion: 1,
			answer: { value: "yes" },
			answeredAt: "2026-12-01T08:00:00.000Z",
		},
		2000,
		{ lhQuestionOccurrence: occurrence },
	);
	return [userMsg("start", 500), posed, answer];
}

function buildPluginCancellationTranscript(): LhMessage[] {
	const assistantId = "asst_pq_cancel";
	const occurrence = {
		messageId: assistantId,
		contentIndex: 0,
		toolCallId: "call_pq_cancel",
		toolName: "pq_quiz",
	};
	const posed = assistantToolMsg(
		[{ id: "call_pq_cancel", name: "pq_quiz", arguments: { question: "Q?", payload: { prompt: "x" } } }],
		1000,
		{ id: assistantId },
	);
	const cancellation = toolResultMsg(
		"call_pq_cancel",
		"pq_quiz",
		{
			kind: "plugin-question-cancelled",
			questionId: "q_pq_cancel",
			occurrence,
			reason: "dismissed",
		},
		2000,
	);
	return [userMsg("start", 500), posed, cancellation];
}

const ALL_TRANSCRIPTS: Record<string, LhMessage[]> = {
	markers: [
		userMsg("hi", 1000),
		assistantTextMsg("hello", 2000),
		...LISTED_CUSTOM_TYPES.map((ct, idx) => markerMsg(ct, 3000 + idx * 100)),
		markerMsg("unknown-custom-marker", 9000),
	],
	cleanQuiz: [
		userMsg("start", 1000),
		assistantToolMsg([{ id: "call_clean", name: "quiz", arguments: validQuizArgs() }], 2000),
		toolResultMsg("call_clean", "quiz", validQuizDetails(), 3000),
	],
	duplicateCallId: [
		assistantToolMsg([{ id: "call_dup", name: "quiz", arguments: validQuizArgs() }], 1000),
		assistantToolMsg([{ id: "call_dup", name: "quiz", arguments: validQuizArgs() }], 2000),
		toolResultMsg("call_dup", "quiz", validQuizDetails(), 3000),
	],
	mismatchedToolName: [
		assistantToolMsg([{ id: "call_mismatch", name: "ask_user_question", arguments: validQuizArgs() }], 1000),
		toolResultMsg("call_mismatch", "quiz", validQuizDetails(), 2000),
	],
	answerBeforeCall: [
		toolResultMsg("call_future", "quiz", validQuizDetails(), 1000),
		assistantToolMsg([{ id: "call_future", name: "quiz", arguments: validQuizArgs() }], 2000),
	],
	dismissedAnswer: [
		assistantToolMsg([{ id: "call_dis", name: "quiz", arguments: validQuizArgs() }], 1000),
		toolResultMsg("call_dis", "quiz", { ...validQuizDetails(), dismissed: true }, 2000),
	],
	erroredQuestionWithoutRecovery: [
		assistantToolMsg([{ id: "call_err", name: "quiz", arguments: validQuizArgs() }], 1000),
		toolResultMsg("call_err", "quiz", { error: "failed" }, 2000, { isError: true }),
	],
	recoveryAfterMalformed: [
		assistantToolMsg([{ id: "call_mal", name: "quiz", arguments: {} }], 1000, { stopReason: "stop" }),
		toolResultMsg("call_mal", "quiz", { questionRecovery: true }, 2000, { isError: true }),
	],
	recoveryWithoutMalformed: [
		assistantTextMsg("no malformed call", 1000),
		toolResultMsg("call_missing_mal", "quiz", { questionRecovery: true }, 2000, { isError: true }),
	],
	pluginAnswer: buildPluginQuestionTranscript(),
	pluginCancellation: buildPluginCancellationTranscript(),
	malformedDetails: [
		assistantToolMsg([{ id: "call_bad_det", name: "quiz", arguments: validQuizArgs() }], 1000),
		toolResultMsg("call_bad_det", "quiz", { kind: "quiz", questionText: 123 }, 2000),
	],
};

describe("inputCausesOf differential", () => {
	// plan 037 part 2: differential check on user/assistant/custom markers of every listed customType plus one unknown customType
	it("classifies user, assistant, every listed customType, and an unknown customType identically to nativeInputCause", () => {
		const causes = differentialCheck(ALL_TRANSCRIPTS.markers!);
		assert.equal(causes[causes.length - 1], "unrecognizable");
	});

	// plan 037 part 2: a clean quiz answer -> learner
	it("classifies a clean quiz answer as learner identically to nativeInputCause", () => {
		const causes = differentialCheck(ALL_TRANSCRIPTS.cleanQuiz!);
		assert.equal(causes[2], "learner");
	});

	// plan 037 part 2: an answer whose call id appears in two earlier assistant messages -> unrecognizable
	it("classifies an answer whose call id appears in two earlier assistant messages as unrecognizable", () => {
		const causes = differentialCheck(ALL_TRANSCRIPTS.duplicateCallId!);
		assert.equal(causes[2], "unrecognizable");
	});

	// plan 037 part 2: an answer whose call name differs from toolName -> unrecognizable
	it("classifies an answer whose call name differs from toolName as unrecognizable", () => {
		const causes = differentialCheck(ALL_TRANSCRIPTS.mismatchedToolName!);
		assert.equal(causes[1], "unrecognizable");
	});

	// plan 037 part 2: an answer that comes before its call -> unrecognizable
	it("classifies an answer that comes before its call as unrecognizable", () => {
		const causes = differentialCheck(ALL_TRANSCRIPTS.answerBeforeCall!);
		assert.equal(causes[0], "unrecognizable");
	});

	// plan 037 part 2: a dismissed answer -> neutral
	it("classifies a dismissed answer as neutral", () => {
		const causes = differentialCheck(ALL_TRANSCRIPTS.dismissedAnswer!);
		assert.equal(causes[1], "neutral");
	});

	// plan 037 part 2: an errored question result without questionRecovery -> neutral
	it("classifies an errored question result without questionRecovery as neutral", () => {
		const causes = differentialCheck(ALL_TRANSCRIPTS.erroredQuestionWithoutRecovery!);
		assert.equal(causes[1], "neutral");
	});

	// plan 037 part 2: a question-recovery result after a malformed call -> learner and without one -> unrecognizable
	it("classifies a question-recovery result after a malformed call as learner and without one as unrecognizable", () => {
		const withMalformed = differentialCheck(ALL_TRANSCRIPTS.recoveryAfterMalformed!);
		assert.equal(withMalformed[1], "learner");
		const withoutMalformed = differentialCheck(ALL_TRANSCRIPTS.recoveryWithoutMalformed!);
		assert.equal(withoutMalformed[1], "unrecognizable");
	});

	// plan 037 part 2: a plugin-question answer to a posed plugin question -> learner
	it("classifies a plugin-question answer to a posed plugin question as learner", () => {
		const causes = differentialCheck(ALL_TRANSCRIPTS.pluginAnswer!);
		assert.equal(causes[2], "learner");
	});

	// plan 037 part 2: a plugin-question cancellation -> neutral
	it("classifies a plugin-question cancellation as neutral", () => {
		const causes = differentialCheck(ALL_TRANSCRIPTS.pluginCancellation!);
		assert.equal(causes[2], "neutral");
	});

	// plan 037 part 2: an answer with malformed details -> unrecognizable
	it("classifies an answer with malformed details as unrecognizable", () => {
		const causes = differentialCheck(ALL_TRANSCRIPTS.malformedDetails!);
		assert.equal(causes[1], "unrecognizable");
	});
});

describe("clock unchanged", () => {
	// plan 037 part 2: clock unchanged for transcripts plus side chats on owned vs fresh non-owned structural copy
	it("learningClock, learnerActivityTimes, and breakState match between owned and structural-copy transcripts with side chats", () => {
		const timings = breakTimings({ intervalMinutes: 25, lengthMinutes: 5, resetMinutes: 15 });
		const now = 20_000;
		const sideChats: SideChatThread[] = [
			{
				id: "sc_1",
				anchor: { messageId: "a_1", partId: "a_1-t0", blockIndex: 0, blockText: "intro" },
				open: false,
				createdAt: new Date(1500).toISOString(),
				messages: [
					{ id: "sm_1", role: "user", text: "why?", at: new Date(2500).toISOString() },
					{ id: "sm_2", role: "assistant", text: "because.", at: new Date(2800).toISOString() },
				],
			},
		];

		for (const [name, transcript] of Object.entries(ALL_TRANSCRIPTS)) {
			const owned = copyImmutableData(transcript);
			const unowned = structuredClone(transcript);
			assert.deepEqual(
				learningClock(owned, sideChats, timings, now),
				learningClock(unowned, sideChats, timings, now),
				`learningClock mismatch for ${name}`,
			);
			assert.deepEqual(
				learnerActivityTimes(owned, sideChats),
				learnerActivityTimes(unowned, sideChats),
				`learnerActivityTimes mismatch for ${name}`,
			);
			assert.deepEqual(
				breakState(owned, sideChats, timings, true, now),
				breakState(unowned, sideChats, timings, true, now),
				`breakState mismatch for ${name}`,
			);
		}
	});
});

describe("inputCausesOf caching", () => {
	// plan 037 part 2: through copyImmutableData(t), two calls return the same array (===)
	it("returns the exact same array reference on repeated calls for copyImmutableData(t)", () => {
		const owned = copyImmutableData(ALL_TRANSCRIPTS.cleanQuiz!);
		const first = inputCausesOf(owned);
		const second = inputCausesOf(owned);
		assert.equal(first, second);
	});
});

describe("scale budget", () => {
	// plan 037 part 2: 20,000 messages with 6,000 answered quizzes; learningClock on a plain array finishes in under 250 ms
	it("learningClock on 20,000 messages with 6,000 answered quizzes finishes in under 250 ms", () => {
		const messages: LhMessage[] = [];
		let t = 1_000_000;
		for (let i = 0; i < 6_000; i++) {
			const callId = `call_scale_${i}`;
			messages.push(
				assistantToolMsg([{ id: callId, name: "quiz", arguments: validQuizArgs() }], t),
				toolResultMsg(callId, "quiz", validQuizDetails(), t + 100),
			);
			t += 200;
		}
		for (let i = 0; i < 8_000; i++) {
			messages.push(i % 2 === 0 ? userMsg(`u ${i}`, t) : assistantTextMsg(`a ${i}`, t));
			t += 100;
		}
		assert.equal(messages.length, 20_000);

		const timings = breakTimings({ intervalMinutes: 25, lengthMinutes: 5, resetMinutes: 15 });
		const start = performance.now();
		const clock = learningClock(messages, undefined, timings, t + 1000);
		const elapsedMs = performance.now() - start;

		assert.ok(clock.startedAt !== null);
		assert.ok(elapsedMs < 250, `expected learningClock to finish in < 250 ms, took ${elapsedMs.toFixed(1)} ms`);
	});
});

describe("tool calls after non-tool blocks", () => {
	// kills M1-d54debd09f: toolCall after a text block in the same assistant message
	it("records quiz tool calls that follow non-tool blocks in the same assistant message", () => {
		const transcript: LhMessage[] = [
			userMsg("start", 1000),
			{
				id: nextId("a"),
				role: "assistant",
				content: [
					{ type: "text", text: "Let us check your understanding." },
					{ type: "toolCall", id: "call_after_text", name: "quiz", arguments: validQuizArgs() },
				],
				api: "anthropic-messages",
				provider: "anthropic",
				model: "claude-sonnet-4-5",
				usage: ZERO_USAGE,
				stopReason: "toolUse",
				timestamp: 2000,
			},
			toolResultMsg("call_after_text", "quiz", validQuizDetails(), 3000),
		];
		const causes = differentialCheck(transcript);
		assert.equal(causes[2], "learner");
	});
});
