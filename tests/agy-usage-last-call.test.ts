import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import type { Tool, UserMessage } from "@earendil-works/pi-ai";
import type { RunAntigravity } from "../src/agent/antigravity/stream.ts";
import type { LhMessage } from "../src/core/index.ts";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-agy-usage-last-call-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { ANTIGRAVITY_MODELS } = await import("../src/agent/antigravity/provider.ts");
const { createAntigravityStream } = await import("../src/agent/antigravity/stream.ts");
const { DEFAULT_COMPACTION_THRESHOLD_TOKENS, estimateTokens } = await import("../src/core/index.ts");
const { projectedContextTokens } = await import("../src/server/compaction.ts");

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

const defaultModel = ANTIGRAVITY_MODELS[0]!;
const hydrogenModel = ANTIGRAVITY_MODELS.find((m) => m.id === "gemini-4-hydrogen")!;
const quizTool: Tool = {
	name: "quiz",
	description: "Ask a quiz",
	parameters: { type: "object", properties: { question: { type: "string" } }, required: ["question"] },
};
const baseContext = normalizeContext({
	systemPrompt: "Teach carefully",
	tools: [quizTool],
	messages: [{ role: "user", content: "Explain this", timestamp: 1000 }],
});

function runEventStreams(streams: Record<string, unknown>[][]): { run: RunAntigravity; calls: { args: string[] }[] } {
	const calls: { args: string[] }[] = [];
	let index = 0;
	const run: RunAntigravity = (_binary, args) => {
		const events = streams[index++];
		assert.ok(events, `unexpected run #${index}`);
		calls.push({ args });
		const lines = events.map((event) => JSON.stringify(event)).join("\n") + "\n";
		return spawn(
			process.execPath,
			[
				"-e",
				`process.stdin.resume(); process.stdin.on('end', () => { process.stdout.write(${JSON.stringify(lines)}); process.exitCode=0; });`,
			],
			{ stdio: "pipe" },
		);
	};
	return { run, calls };
}

describe("agy usage from last model call", () => {
	// plan 054 part 2: usage comes from step_update.usage of the last step_update event with usage; input = input_tokens, cacheRead = cache_read_tokens, output = output_tokens, totalTokens = sum of the three
	it("uses step_update.usage of the last step_update event with usage (recorded trace -> 2175 / 10811 / 74 / 13060)", async () => {
		const { run } = runEventStreams([
			[
				{
					event: "step_update",
					step_update: {
						step_index: 1,
						state: "DONE",
						step_type: "agent_response",
						usage: { input_tokens: 12860, output_tokens: 24, thinking_tokens: 22, cache_read_tokens: 0, total_tokens: 12884 },
					},
				},
				{
					event: "step_update",
					step_update: {
						step_index: 3,
						state: "DONE",
						step_type: "agent_response",
						usage: { input_tokens: 2175, output_tokens: 74, thinking_tokens: 57, cache_read_tokens: 10811, total_tokens: 2249 },
					},
				},
				{ event: "step_update", step_update: { step_index: 4, state: "DONE", step_type: "finish" } },
				{
					event: "result",
					result: {
						status: "SUCCESS",
						structured_output: { text: "Recorded answer.", toolCalls: [] },
						usage: { input_tokens: 15035, output_tokens: 98, thinking_tokens: 79, cache_read_tokens: 10811, total_tokens: 15133 },
					},
				},
			],
		]);

		const result = await createAntigravityStream(run, () => "/fake/agy")(defaultModel, baseContext).result();
		assert.equal(result.stopReason, "stop");
		assert.equal(result.usage.input, 2175);
		assert.equal(result.usage.cacheRead, 10811);
		assert.equal(result.usage.output, 74);
		assert.equal(result.usage.totalTokens, 13060);
	});

	// plan 054 part 2: earlier calls are not added and result.usage is not read on resumed conversations
	it("ignores cumulative result.usage on a resumed run and uses only the last step_update.usage", async () => {
		const chatId = "chat_agy_usage_resumed";
		const { run, calls } = runEventStreams([
			[
				{ event: "init", conversation_id: "conv-resumed-usage" },
				{
					event: "step_update",
					step_update: { step_index: 1, state: "DONE", step_type: "agent_response", usage: { input_tokens: 500, output_tokens: 20, cache_read_tokens: 0 } },
				},
				{
					event: "result",
					result: { status: "SUCCESS", structured_output: { text: "First turn.", toolCalls: [] } },
				},
			],
			[
				{ event: "init", conversation_id: "conv-resumed-usage" },
				{
					event: "step_update",
					step_update: { step_index: 1, state: "DONE", step_type: "agent_response", usage: { input_tokens: 1000, output_tokens: 30, cache_read_tokens: 200 } },
				},
				{
					event: "step_update",
					step_update: { step_index: 2, state: "DONE", step_type: "agent_response", usage: { input_tokens: 1200, output_tokens: 40, cache_read_tokens: 300 } },
				},
				{
					event: "result",
					result: {
						status: "SUCCESS",
						structured_output: { text: "Second turn.", toolCalls: [] },
						usage: { input_tokens: 90000, output_tokens: 5000, cache_read_tokens: 40000 },
					},
				},
			],
		]);

		const streamFn = createAntigravityStream(run, () => "/fake/agy");
		const msg1: UserMessage = { role: "user", content: "Turn 1", timestamp: 1000 };
		const first = await streamFn(defaultModel, normalizeContext({ systemPrompt: "Teach carefully", tools: [quizTool], messages: [msg1] }), { sessionId: chatId }).result();

		const msg2: UserMessage = { role: "user", content: "Turn 2", timestamp: 3000 };
		const second = await streamFn(defaultModel, normalizeContext({ systemPrompt: "Teach carefully", tools: [quizTool], messages: [msg1, first, msg2] }), { sessionId: chatId }).result();

		assert.equal(calls.length, 2);
		assert.ok(calls[1]!.args.includes("--conversation"));
		assert.equal(second.stopReason, "stop");
		assert.equal(second.usage.input, 1200);
		assert.equal(second.usage.output, 40);
		assert.equal(second.usage.cacheRead, 300);
		assert.equal(second.usage.totalTokens, 1540);
	});

	// plan 054 part 2: a run without usage saves 0, e.usage directly on the event is not read, and the answer still arrives
	it("returns 0 usage and delivers the answer when no step_update.usage is present and ignores top-level e.usage", async () => {
		const { run } = runEventStreams([
			[
				{ event: "step_update", usage: { input_tokens: 5000, output_tokens: 200, cache_read_tokens: 1000 } },
				{ event: "step_update", step_update: { step_index: 1, state: "DONE", step_type: "finish" } },
				{ event: "result", result: { status: "SUCCESS", structured_output: { text: "Still arrives.", toolCalls: [] } } },
			],
		]);

		const result = await createAntigravityStream(run, () => "/fake/agy")(defaultModel, baseContext).result();
		assert.equal(result.stopReason, "stop");
		assert.deepEqual(result.content, [{ type: "text", text: "Still arrives." }]);
		assert.equal(result.usage.input, 0);
		assert.equal(result.usage.output, 0);
		assert.equal(result.usage.cacheRead, 0);
		assert.equal(result.usage.totalTokens, 0);
	});

	// plan 054 part 2: a value that is missing, negative, or not a finite number counts as 0 and the answer still arrives
	it("treats missing, negative, and non-finite usage values as 0 while delivering the answer", async () => {
		const { run } = runEventStreams([
			[
				{
					event: "step_update",
					step_update: {
						step_index: 1,
						state: "DONE",
						step_type: "agent_response",
						usage: { input_tokens: -50, output_tokens: "bad", cache_read_tokens: null },
					},
				},
				{
					event: "result",
					result: { status: "SUCCESS", structured_output: { text: "Sanitized.", toolCalls: [] } },
				},
			],
			[
				{
					event: "step_update",
					step_update: {
						step_index: 1,
						state: "DONE",
						step_type: "agent_response",
						usage: { input_tokens: 300, cache_read_tokens: -10 },
					},
				},
				{
					event: "result",
					result: { status: "SUCCESS", structured_output: { text: "Partial.", toolCalls: [] } },
				},
			],
		]);

		const streamFn = createAntigravityStream(run, () => "/fake/agy");
		const allInvalid = await streamFn(defaultModel, baseContext).result();
		assert.equal(allInvalid.stopReason, "stop");
		assert.deepEqual(allInvalid.content, [{ type: "text", text: "Sanitized." }]);
		assert.equal(allInvalid.usage.input, 0);
		assert.equal(allInvalid.usage.output, 0);
		assert.equal(allInvalid.usage.cacheRead, 0);
		assert.equal(allInvalid.usage.totalTokens, 0);

		const partial = await streamFn(defaultModel, baseContext).result();
		assert.equal(partial.stopReason, "stop");
		assert.deepEqual(partial.content, [{ type: "text", text: "Partial." }]);
		assert.equal(partial.usage.input, 300);
		assert.equal(partial.usage.output, 0);
		assert.equal(partial.usage.cacheRead, 0);
		assert.equal(partial.usage.totalTokens, 300);
	});

	// plan 054 part 2: after a Sonnet retry, the usage is the retry run's last call
	it("uses the retry run's last step_update.usage after a Sonnet fallback retry", async () => {
		const { run, calls } = runEventStreams([
			[
				{
					event: "step_update",
					step_update: { step_index: 1, state: "DONE", step_type: "agent_response", usage: { input_tokens: 9999, output_tokens: 888, cache_read_tokens: 777 } },
				},
				{ event: "result", result: { status: "SUCCESS" } },
			],
			[
				{
					event: "step_update",
					step_update: { step_index: 1, state: "DONE", step_type: "agent_response", usage: { input_tokens: 400, output_tokens: 15, cache_read_tokens: 50 } },
				},
				{
					event: "step_update",
					step_update: { step_index: 2, state: "DONE", step_type: "agent_response", usage: { input_tokens: 600, output_tokens: 25, cache_read_tokens: 100 } },
				},
				{
					event: "result",
					result: { status: "SUCCESS", structured_output: { text: "Retry answer.", toolCalls: [] } },
				},
			],
		]);

		const result = await createAntigravityStream(run, () => "/fake/agy")(hydrogenModel, baseContext).result();
		assert.equal(calls.length, 2);
		assert.equal(result.stopReason, "stop");
		assert.equal(result.model, "claude-sonnet-5-5");
		assert.equal(result.usage.input, 600);
		assert.equal(result.usage.output, 25);
		assert.equal(result.usage.cacheRead, 100);
		assert.equal(result.usage.totalTokens, 725);
	});

	// plan 054 part 2: an answer saved with a measured size over the token limit makes projectedContextTokens exceed it although characters / 4 stays under it
	it("saved answer with measured usage over the token limit makes projectedContextTokens exceed the limit while characters / 4 stays under it", async () => {
		const { run } = runEventStreams([
			[
				{
					event: "step_update",
					step_update: {
						step_index: 1,
						state: "DONE",
						step_type: "agent_response",
						usage: { input_tokens: 140000, output_tokens: 500, cache_read_tokens: 15000 },
					},
				},
				{
					event: "result",
					result: { status: "SUCCESS", structured_output: { text: "Short reply.", toolCalls: [] } },
				},
			],
		]);

		const result = await createAntigravityStream(run, () => "/fake/agy")(defaultModel, baseContext).result();
		const messages: LhMessage[] = [
			{ id: "u1", role: "user", content: "Explain this", timestamp: 1000 } as LhMessage,
			{ ...result, id: "a1" } as unknown as LhMessage,
		];

		assert.ok(estimateTokens(messages) < DEFAULT_COMPACTION_THRESHOLD_TOKENS);
		assert.ok(projectedContextTokens(messages, 100) > DEFAULT_COMPACTION_THRESHOLD_TOKENS);
	});

	// plan 054 part 2: usage comes from the last step_update event that has a usage object
	it("ignores a later step_update whose usage is not an object", async () => {
		const { run } = runEventStreams([
			[
				{
					event: "step_update",
					step_update: { step_index: 1, state: "DONE", step_type: "agent_response", usage: { input_tokens: 100, output_tokens: 20, cache_read_tokens: 30 } },
				},
				{
					event: "step_update",
					step_update: { step_index: 2, state: "DONE", step_type: "finish", usage: "not-an-object" },
				},
				{
					event: "result",
					result: { status: "SUCCESS", structured_output: { text: "Done.", toolCalls: [] } },
				},
			],
		]);

		const result = await createAntigravityStream(run, () => "/fake/agy")(defaultModel, baseContext).result();
		assert.equal(result.stopReason, "stop");
		assert.equal(result.usage.input, 100);
		assert.equal(result.usage.output, 20);
		assert.equal(result.usage.cacheRead, 30);
		assert.equal(result.usage.totalTokens, 150);
	});
});
