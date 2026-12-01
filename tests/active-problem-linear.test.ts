import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AssistantMessage, ToolResultMessage, UserMessage } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { copyImmutableData } from "../src/core/immutable-data.ts";
import {
	activeProblemOccurrenceOf,
	activeProblemOf,
	newProblemDismissedMarker,
	PRACTICE_CONCLUDE_TOOL,
	PRACTICE_PROBLEM_TOOL,
	practiceProblemForCall,
	type LhMessage,
} from "../src/core/native-messages.ts";
import type { PluginProblemSnapshot } from "../src/core/plugin-problems.ts";
import type { PluginSubmissionOccurrence } from "../src/core/plugin-submissions.ts";

// Pre-change oracle using practiceProblemForCall and a local clean-id set.
function oracleActiveProblemCallOf(
	messages: readonly LhMessage[],
): { occurrence: PluginSubmissionOccurrence; input: unknown; pluginProblem?: PluginProblemSnapshot } | null {
	const cleanCallIds = new Set<string>();
	for (const m of messages) {
		if (m.role === "toolResult" && !m.isError) cleanCallIds.add(m.toolCallId);
	}
	for (let mi = messages.length - 1; mi >= 0; mi--) {
		const m = messages[mi]!;
		if (m.role === "custom") {
			if (m.customType === "problem-dismissed") return null;
			continue;
		}
		if (m.role === "assistant") {
			for (let bi = m.content.length - 1; bi >= 0; bi--) {
				const block = m.content[bi]!;
				if (block.type !== "toolCall") continue;
				if (block.name === PRACTICE_CONCLUDE_TOOL) {
					if (cleanCallIds.has(block.id)) return null;
					continue;
				}
				const occurrence = { messageId: m.id, contentIndex: bi, toolCallId: block.id, toolName: block.name };
				const problem = practiceProblemForCall(messages, occurrence);
				if (problem && cleanCallIds.has(block.id)) return { occurrence, ...problem };
			}
		}
	}
	return null;
}

function oracleActiveProblemOf(
	messages: readonly LhMessage[],
): { toolCallId: string; input: unknown; pluginProblem?: PluginProblemSnapshot } | null {
	const active = oracleActiveProblemCallOf(messages);
	return active
		? { toolCallId: active.occurrence.toolCallId, input: active.input, ...(active.pluginProblem ? { pluginProblem: active.pluginProblem } : {}) }
		: null;
}

function oracleActiveProblemOccurrenceOf(messages: readonly LhMessage[]): PluginSubmissionOccurrence | null {
	return oracleActiveProblemCallOf(messages)?.occurrence ?? null;
}

const ZERO_USAGE = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
} as const;

function userMsg(id: string, text = "hello"): LhMessage & UserMessage {
	return { id, role: "user", content: text, timestamp: 1 };
}

function assistantMsg(id: string, content: AssistantMessage["content"]): LhMessage & AssistantMessage {
	return {
		id,
		role: "assistant",
		content,
		api: "faux",
		provider: "synthetic",
		model: "test-model",
		usage: ZERO_USAGE,
		stopReason: content.some((b) => b.type === "toolCall") ? "toolUse" : "stop",
		timestamp: 2,
	};
}

function toolResultMsg(
	id: string,
	toolCallId: string,
	toolName: string,
	options?: { isError?: boolean; details?: unknown },
): LhMessage & ToolResultMessage {
	// @ts-expect-error locked test helper types details as unknown instead of JsonValue
	return {
		id,
		role: "toolResult",
		toolCallId,
		toolName,
		content: [{ type: "text", text: options?.isError ? "error" : "ok" }],
		...(options?.details !== undefined ? { details: options.details } : {}),
		isError: options?.isError ?? false,
		timestamp: 3,
	};
}

function problemArgs(statement: string): Record<string, unknown> {
	return {
		statement,
		mode: "recall",
		modelSolution: "solution",
	};
}

function validPluginProblemSnapshot(): PluginProblemSnapshot {
	return {
		protocolVersion: 1,
		problemId: "prob-1",
		pluginId: "test-plugin",
		typeId: "custom_problem",
		label: "Custom Problem",
		contractVersion: 1,
		input: {
			statement: "Solve x + 1 = 2",
			mode: "recall",
			modelSolution: "x = 1",
			payload: { prompt: "Solve it" },
		},
		problemSchema: Type.Object({ prompt: Type.String() }, { additionalProperties: false }),
		submissionSchema: Type.Object({ answer: Type.String() }, { additionalProperties: false }),
		requiresSubmissionRefinement: false,
		requiresProcessing: false,
	};
}

describe("plan 037 part 1: active problem in one pass", () => {
	const differentialCases: Array<{ name: string; transcript: () => LhMessage[]; check?: (t: LhMessage[]) => void }> = [
		{
			// plan 037 part 1: differential case - no tool calls
			name: "no tool calls",
			transcript: () => [
				userMsg("u1", "Explain derivatives"),
				assistantMsg("a1", [{ type: "text", text: "A derivative measures rate of change." }]),
			],
			check: (t) => assert.equal(activeProblemOf(t), null),
		},
		{
			// plan 037 part 1: differential case - teaching transcript of quiz/ask calls only (-> null)
			name: "teaching transcript of quiz/ask calls only",
			transcript: () => [
				userMsg("u1", "Quiz me"),
				assistantMsg("a1", [{ type: "toolCall", id: "call_q1", name: "quiz", arguments: { question: "2+2?" } }]),
				toolResultMsg("r1", "call_q1", "quiz"),
				assistantMsg("a2", [{ type: "toolCall", id: "call_ask1", name: "ask", arguments: { question: "Why?" } }]),
				toolResultMsg("r2", "call_ask1", "ask"),
			],
			check: (t) => assert.equal(activeProblemOf(t), null),
		},
		{
			// plan 037 part 1: differential case - a clean problem pose
			name: "clean problem pose",
			transcript: () => [
				userMsg("u1", "Give me a problem"),
				// @ts-expect-error locked test helper problemArgs returns Record<string, unknown> instead of JsonObject
				assistantMsg("a1", [{ type: "toolCall", id: "call_p1", name: PRACTICE_PROBLEM_TOOL, arguments: problemArgs("Find x") }]),
				toolResultMsg("r1", "call_p1", PRACTICE_PROBLEM_TOOL),
			],
			check: (t) => assert.equal(activeProblemOf(t)?.toolCallId, "call_p1"),
		},
		{
			// plan 037 part 1: differential case - a pose then a clean conclude (-> null)
			name: "pose then clean conclude",
			transcript: () => [
				// @ts-expect-error locked test helper problemArgs returns Record<string, unknown> instead of JsonObject
				assistantMsg("a1", [{ type: "toolCall", id: "call_p1", name: PRACTICE_PROBLEM_TOOL, arguments: problemArgs("Find x") }]),
				toolResultMsg("r1", "call_p1", PRACTICE_PROBLEM_TOOL),
				assistantMsg("a2", [{ type: "toolCall", id: "call_c1", name: PRACTICE_CONCLUDE_TOOL, arguments: { outcome: "solved" } }]),
				toolResultMsg("r2", "call_c1", PRACTICE_CONCLUDE_TOOL),
			],
			check: (t) => assert.equal(activeProblemOf(t), null),
		},
		{
			// plan 037 part 1: differential case - a pose then an errored conclude (-> the pose)
			name: "pose then errored conclude",
			transcript: () => [
				// @ts-expect-error locked test helper problemArgs returns Record<string, unknown> instead of JsonObject
				assistantMsg("a1", [{ type: "toolCall", id: "call_p1", name: PRACTICE_PROBLEM_TOOL, arguments: problemArgs("Find x") }]),
				toolResultMsg("r1", "call_p1", PRACTICE_PROBLEM_TOOL),
				assistantMsg("a2", [{ type: "toolCall", id: "call_c1", name: PRACTICE_CONCLUDE_TOOL, arguments: { outcome: "solved" } }]),
				toolResultMsg("r2", "call_c1", PRACTICE_CONCLUDE_TOOL, { isError: true }),
			],
			check: (t) => assert.equal(activeProblemOf(t)?.toolCallId, "call_p1"),
		},
		{
			// plan 037 part 1: a dangling conclude (no toolResult) keeps scanning (-> the pose)
			name: "pose then dangling conclude",
			transcript: () => [
				// @ts-expect-error locked test helper problemArgs returns Record<string, unknown> instead of JsonObject
				assistantMsg("a1", [{ type: "toolCall", id: "call_p1", name: PRACTICE_PROBLEM_TOOL, arguments: problemArgs("Find x") }]),
				toolResultMsg("r1", "call_p1", PRACTICE_PROBLEM_TOOL),
				assistantMsg("a2", [{ type: "toolCall", id: "call_c1", name: PRACTICE_CONCLUDE_TOOL, arguments: { outcome: "solved" } }]),
			],
			check: (t) => assert.equal(activeProblemOf(t)?.toolCallId, "call_p1"),
		},
		{
			// plan 037 part 1: differential case - a pose then problem-dismissed (-> null)
			name: "pose then problem-dismissed",
			transcript: () => [
				// @ts-expect-error locked test helper problemArgs returns Record<string, unknown> instead of JsonObject
				assistantMsg("a1", [{ type: "toolCall", id: "call_p1", name: PRACTICE_PROBLEM_TOOL, arguments: problemArgs("Find x") }]),
				toolResultMsg("r1", "call_p1", PRACTICE_PROBLEM_TOOL),
				newProblemDismissedMarker("call_p1"),
			],
			check: (t) => assert.equal(activeProblemOf(t), null),
		},
		{
			// plan 037 part 1: differential case - an errored pose (-> null)
			name: "errored pose",
			transcript: () => [
				// @ts-expect-error locked test helper problemArgs returns Record<string, unknown> instead of JsonObject
				assistantMsg("a1", [{ type: "toolCall", id: "call_p1", name: PRACTICE_PROBLEM_TOOL, arguments: problemArgs("Find x") }]),
				toolResultMsg("r1", "call_p1", PRACTICE_PROBLEM_TOOL, { isError: true }),
			],
			check: (t) => assert.equal(activeProblemOf(t), null),
		},
		{
			// plan 037 part 1: differential case - a dangling pose with no result (-> null)
			name: "dangling pose with no result",
			transcript: () => [
				// @ts-expect-error locked test helper problemArgs returns Record<string, unknown> instead of JsonObject
				assistantMsg("a1", [{ type: "toolCall", id: "call_p1", name: PRACTICE_PROBLEM_TOOL, arguments: problemArgs("Find x") }]),
			],
			check: (t) => assert.equal(activeProblemOf(t), null),
		},
		{
			// plan 037 part 1: differential case - a plugin problem (clean result with details.pluginProblem)
			name: "plugin problem with clean result",
			transcript: () => [
				assistantMsg("a1", [{ type: "toolCall", id: "call_plug1", name: "plugin_custom_problem", arguments: { prompt: "Solve it" } }]),
				toolResultMsg("r1", "call_plug1", "plugin_custom_problem", {
					details: { pluginProblem: validPluginProblemSnapshot() },
				}),
			],
			check: (t) => {
				const active = activeProblemOf(t);
				assert.equal(active?.toolCallId, "call_plug1");
				assert.equal(active?.pluginProblem?.problemId, "prob-1");
			},
		},
		{
			// plan 037 part 1: differential case - a plugin problem whose result is errored
			name: "plugin problem whose result is errored",
			transcript: () => [
				assistantMsg("a1", [{ type: "toolCall", id: "call_plug1", name: "plugin_custom_problem", arguments: { prompt: "Solve it" } }]),
				toolResultMsg("r1", "call_plug1", "plugin_custom_problem", {
					isError: true,
					details: { pluginProblem: validPluginProblemSnapshot() },
				}),
			],
			check: (t) => assert.equal(activeProblemOf(t), null),
		},
		{
			// plan 037 part 1: differential case - two poses in one assistant message (the later clean one wins)
			name: "two poses in one assistant message",
			transcript: () => [
				assistantMsg("a1", [
					// @ts-expect-error locked test helper problemArgs returns Record<string, unknown> instead of JsonObject
					{ type: "toolCall", id: "call_p1", name: PRACTICE_PROBLEM_TOOL, arguments: problemArgs("First") },
					// @ts-expect-error locked test helper problemArgs returns Record<string, unknown> instead of JsonObject
					{ type: "toolCall", id: "call_p2", name: PRACTICE_PROBLEM_TOOL, arguments: problemArgs("Second") },
				]),
				toolResultMsg("r1", "call_p1", PRACTICE_PROBLEM_TOOL),
				toolResultMsg("r2", "call_p2", PRACTICE_PROBLEM_TOOL),
			],
			check: (t) => assert.equal(activeProblemOf(t)?.toolCallId, "call_p2"),
		},
		{
			// plan 037 part 1: differential case - an older clean pose, then a newer errored pose (-> the older one)
			name: "older clean pose then newer errored pose",
			transcript: () => [
				// @ts-expect-error locked test helper problemArgs returns Record<string, unknown> instead of JsonObject
				assistantMsg("a1", [{ type: "toolCall", id: "call_p1", name: PRACTICE_PROBLEM_TOOL, arguments: problemArgs("Older") }]),
				toolResultMsg("r1", "call_p1", PRACTICE_PROBLEM_TOOL),
				// @ts-expect-error locked test helper problemArgs returns Record<string, unknown> instead of JsonObject
				assistantMsg("a2", [{ type: "toolCall", id: "call_p2", name: PRACTICE_PROBLEM_TOOL, arguments: problemArgs("Newer") }]),
				toolResultMsg("r2", "call_p2", PRACTICE_PROBLEM_TOOL, { isError: true }),
			],
			check: (t) => assert.equal(activeProblemOf(t)?.toolCallId, "call_p1"),
		},
		{
			// plan 037 part 1: differential case - duplicate assistant message id where the later copy holds the pose
			name: "duplicate assistant message id where later copy holds the pose",
			transcript: () => [
				assistantMsg("dup_a", [{ type: "text", text: "First copy without pose" }]),
				// @ts-expect-error locked test helper problemArgs returns Record<string, unknown> instead of JsonObject
				assistantMsg("dup_a", [{ type: "toolCall", id: "call_p1", name: PRACTICE_PROBLEM_TOOL, arguments: problemArgs("Hidden") }]),
				toolResultMsg("r1", "call_p1", PRACTICE_PROBLEM_TOOL),
			],
			check: (t) => assert.equal(activeProblemOf(t), null),
		},
	];

	for (const tc of differentialCases) {
		it(`differential: ${tc.name}`, () => {
			const t = tc.transcript();
			assert.deepEqual(activeProblemOf(t), oracleActiveProblemOf(t));
			assert.deepEqual(activeProblemOccurrenceOf(t), oracleActiveProblemOccurrenceOf(t));
			tc.check?.(t);
		});
	}

	// plan 037 part 1: through copyImmutableData(t), two calls return the same object (===);
	// a plain (non-owned) array still returns the correct result.
	it("caching: copyImmutableData returns same occurrence reference and plain array still works", () => {
		const plain: LhMessage[] = [
			userMsg("u1", "Give me a problem"),
			// @ts-expect-error locked test helper problemArgs returns Record<string, unknown> instead of JsonObject
			assistantMsg("a1", [{ type: "toolCall", id: "call_p1", name: PRACTICE_PROBLEM_TOOL, arguments: problemArgs("Find x") }]),
			toolResultMsg("r1", "call_p1", PRACTICE_PROBLEM_TOOL),
		];
		const owned = copyImmutableData(plain);

		const occ1 = activeProblemOccurrenceOf(owned);
		const occ2 = activeProblemOccurrenceOf(owned);
		assert.ok(occ1 !== null);
		assert.equal(occ1, occ2);

		assert.deepEqual(activeProblemOf(plain), oracleActiveProblemOf(plain));
		assert.deepEqual(activeProblemOccurrenceOf(plain), oracleActiveProblemOccurrenceOf(plain));
	});

	// plan 037 part 1: synthetic transcript of 20,000 messages with 6,000 quiz tool calls
	// and results and no problem; activeProblemOf on a plain array returns null in under 250 ms.
	it("scale budget: 20,000 messages with 6,000 quiz calls under 250 ms", () => {
		const transcript: LhMessage[] = [];
		for (let i = 0; i < 6000; i++) {
			const callId = `quiz_${i}`;
			transcript.push(userMsg(`u_${i}`, `turn ${i}`));
			transcript.push(assistantMsg(`a_${i}`, [{ type: "toolCall", id: callId, name: "quiz", arguments: { question: `Q${i}` } }]));
			transcript.push(toolResultMsg(`r_${i}`, callId, "quiz"));
		}
		for (let i = 0; i < 2000; i++) {
			transcript.push(userMsg(`tail_${i}`, `note ${i}`));
		}
		assert.equal(transcript.length, 20_000);

		const start = performance.now();
		const result = activeProblemOf(transcript);
		const elapsedMs = performance.now() - start;

		assert.equal(result, null);
		assert.ok(elapsedMs < 250, `expected activeProblemOf to finish in < 250 ms, took ${elapsedMs.toFixed(1)} ms`);
	});
});
