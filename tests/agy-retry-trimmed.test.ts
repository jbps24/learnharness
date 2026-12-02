import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import type { AssistantMessage, JsonObject, Message, Tool, ToolResultMessage, UserMessage } from "@earendil-works/pi-ai";
import { fingerprint, readLink, removeWorkspace, writeLink } from "../src/agent/antigravity/link.ts";
import { ANTIGRAVITY_MODELS } from "../src/agent/antigravity/provider.ts";
import { AGY_MAX_INPUT_BYTES, AGY_TRANSCRIPT_END } from "../src/agent/antigravity/request.ts";
import { buildAntigravityPrompt } from "../src/agent/antigravity/request.ts";
import { ANTIGRAVITY_FALLBACK_MODEL, ANTIGRAVITY_NO_ANSWER, createAntigravityStream, type RunAntigravity } from "../src/agent/antigravity/stream.ts";
import { toClaudeInput } from "../src/agent/claude-code/transcript.ts";

const hydrogenModel = ANTIGRAVITY_MODELS.find((m) => m.id === "gemini-4-hydrogen")!;
const quizTool: Tool = {
	name: "quiz",
	description: "Ask a quiz",
	parameters: { type: "object", properties: { question: { type: "string" } }, required: ["question"] },
};

const createdChats: string[] = [];

function trackChat(chatId: string): string {
	createdChats.push(chatId);
	return chatId;
}

afterEach(() => {
	while (createdChats.length > 0) {
		const id = createdChats.pop()!;
		try {
			removeWorkspace(id);
		} catch {
			// Best-effort cleanup.
		}
	}
});

interface FakeCall {
	args: string[];
	cwd: string;
	prompt: string;
}

interface FakeStep {
	conversationId?: string;
	result: Record<string, unknown>;
}

function fakeSequence(sequence: FakeStep[]) {
	const calls: FakeCall[] = [];
	let index = 0;
	const run: RunAntigravity = (_binary, args, options) => {
		const step = sequence[index++];
		assert.ok(step, `unexpected run #${index}`);
		calls.push({
			args,
			cwd: options.cwd,
			prompt: fs.readFileSync(path.join(options.cwd, "request.txt"), "utf8"),
		});
		const lines = [
			...(step.conversationId ? [JSON.stringify({ event: "init", conversation_id: step.conversationId })] : []),
			JSON.stringify({ event: "result", result: step.result }),
		].join("\n") + "\n";
		return spawn(
			process.execPath,
			["-e", `process.stdin.resume(); process.stdin.on('end', () => { process.stdout.write(${JSON.stringify(lines)}); process.exitCode=0; });`],
			{ stdio: "pipe" },
		);
	};
	return { run, calls };
}

function userMsg(text: string, timestamp = 1000): UserMessage {
	return { role: "user", content: text, timestamp };
}

function assistantMsg(text: string, toolCalls: { id: string; name: string; arguments: JsonObject }[] = [], timestamp = 2000): AssistantMessage {
	return {
		role: "assistant",
		content: [
			...(text ? [{ type: "text" as const, text }] : []),
			...toolCalls.map((call) => ({ type: "toolCall" as const, ...call })),
		],
		api: "antigravity-cli",
		provider: "antigravity",
		model: hydrogenModel.id,
		stopReason: toolCalls.length ? "toolUse" : "stop",
		timestamp,
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
	};
}

function toolResultMsg(toolCallId: string, toolName: string, text: string, timestamp = 3000): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId,
		toolName,
		content: [{ type: "text", text }],
		isError: false,
		timestamp,
	};
}

function seedResumableLink(chatId: string, messages: Message[], conversationId = "conv-gemini-1"): void {
	const input = toClaudeInput(messages);
	const conversation = messages.filter((m) => m.role !== "system");
	const sent = conversation.length - 2;
	assert.equal(conversation[sent]?.role, "assistant");
	writeLink(chatId, {
		conversationId,
		fingerprint: fingerprint(input.systemPrompt, input.tools, conversation.slice(0, sent)),
		model: hydrogenModel.id,
		messageCount: sent,
	});
}

function argValue(args: string[], flag: string): string | undefined {
	const idx = args.indexOf(flag);
	return idx === -1 ? undefined : args[idx + 1];
}

describe("agy-retry-trimmed", () => {
	// plan 035 part 4: unusable Gemini run with full replay over AGY_MAX_INPUT_BYTES sends trimmed Sonnet retry <= 192 KB with leading context and newest messages, lacking oldest exchange, returns answer with claude-sonnet-5-5 and no link file
	it("trims oldest exchange when full replay exceeds 192 KB, keeps leading context and newest messages, sets claude-sonnet-5-5, and writes no link", async () => {
		const chatId = trackChat("agy_retry_trimmed_over_cap");
		const messages: Message[] = [
			userMsg("LESSON_RECORD_MARKER", 800),
			userMsg("COMPACTION_SUMMARY_MARKER", 900),
			userMsg("COURSE_NOTES_MARKER", 1000),
			assistantMsg(`OLDEST_EXCHANGE_ASSISTANT ${"a".repeat(25_000)}`, [], 2000),
			userMsg(`OLDEST_EXCHANGE_USER ${"b".repeat(45_000)}`, 3000),
			assistantMsg(`MIDDLE_EXCHANGE_ASSISTANT ${"c".repeat(70_000)}`, [], 4000),
			userMsg(`MIDDLE_EXCHANGE_USER ${"d".repeat(70_000)}`, 5000),
			assistantMsg("NEWEST_ASSISTANT_MARKER", [], 6000),
			userMsg("NEWEST_USER_MARKER", 7000),
		];
		const ctx = normalizeContext({ systemPrompt: "Teach carefully", tools: [quizTool], messages });
		seedResumableLink(chatId, ctx.messages);

		const { run, calls } = fakeSequence([
			{ conversationId: "conv-gemini-1", result: { status: "SUCCESS", usage: { input_tokens: 10, output_tokens: 5, cache_read_tokens: 0 } } },
			{ conversationId: "conv-sonnet-1", result: { status: "SUCCESS", structured_output: { text: "Trimmed Sonnet answer", toolCalls: [] }, usage: { input_tokens: 50, output_tokens: 15, cache_read_tokens: 0 } } },
		]);

		const result = await createAntigravityStream(run, () => "/fake/agy")(hydrogenModel, ctx, { sessionId: chatId, reasoning: "xhigh" }).result();

		assert.equal(calls.length, 2);
		assert.equal(argValue(calls[0]!.args, "--conversation"), "conv-gemini-1");
		assert.equal(argValue(calls[1]!.args, "--conversation"), undefined);
		assert.equal(argValue(calls[1]!.args, "--model"), ANTIGRAVITY_FALLBACK_MODEL);
		assert.equal(argValue(calls[1]!.args, "--effort"), "high");

		const retryPrompt = calls[1]!.prompt;
		assert.ok(Buffer.byteLength(retryPrompt) <= AGY_MAX_INPUT_BYTES);
		assert.ok(retryPrompt.includes("Teach carefully"));
		assert.ok(retryPrompt.includes("Available harness tools"));
		assert.ok(retryPrompt.includes("LESSON_RECORD_MARKER"));
		assert.ok(retryPrompt.includes("COMPACTION_SUMMARY_MARKER"));
		assert.ok(retryPrompt.includes("COURSE_NOTES_MARKER"));
		assert.ok(retryPrompt.includes("NEWEST_ASSISTANT_MARKER"));
		assert.ok(retryPrompt.includes("NEWEST_USER_MARKER"));
		assert.equal(retryPrompt.includes("OLDEST_EXCHANGE_ASSISTANT"), false);
		assert.equal(retryPrompt.includes("OLDEST_EXCHANGE_USER"), false);

		assert.equal(result.stopReason, "stop");
		assert.deepEqual(result.content, [{ type: "text", text: "Trimmed Sonnet answer" }]);
		assert.equal(result.model, ANTIGRAVITY_FALLBACK_MODEL);
		assert.equal(readLink(chatId), null);
	});

	// plan 035 part 4: an assistant message's tool calls leave together with their tool results and the kept part never starts with a tool result
	it("drops assistant tool calls together with all their tool results so kept part never starts with a tool result", async () => {
		const chatId = trackChat("agy_retry_trimmed_tool_calls");
		const messages: Message[] = [
			userMsg("LEADING_CONTEXT_MARKER", 1000),
			assistantMsg(
				"OLD_TOOL_CALL_ASSISTANT",
				[
					{ id: "tc-1", name: "quiz", arguments: { question: "OLD_TC_1_ARG" } },
					{ id: "tc-2", name: "quiz", arguments: { question: "OLD_TC_2_ARG" } },
				],
				2000,
			),
			toolResultMsg("tc-1", "quiz", `OLD_TOOL_RESULT_1 ${"e".repeat(65_000)}`, 3000),
			toolResultMsg("tc-2", "quiz", "OLD_TOOL_RESULT_2", 3500),
			assistantMsg(`KEPT_ASSISTANT_MARKER ${"f".repeat(70_000)}`, [], 4000),
			userMsg(`KEPT_USER_MARKER ${"g".repeat(70_000)}`, 5000),
			assistantMsg("LATEST_ASSISTANT_MARKER", [], 6000),
			userMsg("LATEST_USER_MARKER", 7000),
		];
		const ctx = normalizeContext({ systemPrompt: "Teach carefully", tools: [quizTool], messages });
		seedResumableLink(chatId, ctx.messages);

		const { run, calls } = fakeSequence([
			{ conversationId: "conv-gemini-1", result: { status: "SUCCESS", structured_output: { text: "bad", toolCalls: [] }, response: "[assistant]\ninvented" } },
			{ conversationId: "conv-sonnet-2", result: { status: "SUCCESS", structured_output: { text: "Recovered after tool drop", toolCalls: [] } } },
		]);

		const result = await createAntigravityStream(run, () => "/fake/agy")(hydrogenModel, ctx, { sessionId: chatId }).result();

		assert.equal(calls.length, 2);
		const retryPrompt = calls[1]!.prompt;
		assert.ok(Buffer.byteLength(retryPrompt) <= AGY_MAX_INPUT_BYTES);
		assert.ok(retryPrompt.includes("LEADING_CONTEXT_MARKER"));
		assert.ok(retryPrompt.includes("KEPT_ASSISTANT_MARKER"));
		assert.ok(retryPrompt.includes("LATEST_USER_MARKER"));
		assert.equal(retryPrompt.includes("OLD_TOOL_CALL_ASSISTANT"), false);
		assert.equal(retryPrompt.includes("OLD_TC_1_ARG"), false);
		assert.equal(retryPrompt.includes("OLD_TC_2_ARG"), false);
		assert.equal(retryPrompt.includes("OLD_TOOL_RESULT_1"), false);
		assert.equal(retryPrompt.includes("OLD_TOOL_RESULT_2"), false);
		assert.equal(retryPrompt.slice(0, retryPrompt.indexOf(AGY_TRANSCRIPT_END)).includes("[tool result"), false);
		// plan 035 part 4: no note about the omission is added between the leading context and the kept messages
		const gap = retryPrompt.slice(retryPrompt.indexOf("LEADING_CONTEXT_MARKER") + "LEADING_CONTEXT_MARKER".length, retryPrompt.indexOf("KEPT_ASSISTANT_MARKER"));
		assert.match(gap, /^\s*(\[assistant\])?\s*$/);

		assert.equal(result.stopReason, "stop");
		assert.equal(result.model, ANTIGRAVITY_FALLBACK_MODEL);
		assert.equal(readLink(chatId), null);
	});

	// plan 035 part 4: replay under AGY_MAX_INPUT_BYTES sends untrimmed retry and writes link as today
	it("sends untrimmed retry and writes link when full replay is under 192 KB", async () => {
		const chatId = trackChat("agy_retry_untrimmed_under_cap");
		const messages: Message[] = [
			userMsg("LEADING_CONTEXT", 1000),
			assistantMsg("OLDEST_ASSISTANT", [], 2000),
			userMsg("OLDEST_USER", 3000),
			assistantMsg("NEWEST_ASSISTANT", [], 4000),
			userMsg("NEWEST_USER", 5000),
		];
		const ctx = normalizeContext({ systemPrompt: "Teach carefully", tools: [quizTool], messages });
		seedResumableLink(chatId, ctx.messages);

		const { run, calls } = fakeSequence([
			{ conversationId: "conv-gemini-1", result: { status: "SUCCESS" } },
			{ conversationId: "conv-sonnet-under", result: { status: "SUCCESS", structured_output: { text: "Untrimmed Sonnet answer", toolCalls: [] } } },
		]);

		const result = await createAntigravityStream(run, () => "/fake/agy")(hydrogenModel, ctx, { sessionId: chatId }).result();

		assert.equal(calls.length, 2);
		const retryPrompt = calls[1]!.prompt;
		assert.ok(retryPrompt.includes("LEADING_CONTEXT"));
		assert.ok(retryPrompt.includes("OLDEST_ASSISTANT"));
		assert.ok(retryPrompt.includes("OLDEST_USER"));
		assert.ok(retryPrompt.includes("NEWEST_ASSISTANT"));
		assert.ok(retryPrompt.includes("NEWEST_USER"));

		assert.equal(result.stopReason, "stop");
		assert.deepEqual(result.content, [{ type: "text", text: "Untrimmed Sonnet answer" }]);
		assert.equal(result.model, ANTIGRAVITY_FALLBACK_MODEL);
		const link = readLink(chatId);
		assert.ok(link);
		assert.equal(link.conversationId, "conv-sonnet-under");
		assert.equal(link.model, ANTIGRAVITY_FALLBACK_MODEL);
	});

	// plan 035 part 4: if retry still does not fit with every droppable message left out, turn ends with antigravityTooLargeMessage
	it("fails with antigravityTooLargeMessage when replay cannot fit even with every droppable message left out", async () => {
		const chatId = trackChat("agy_retry_cannot_fit");
		const messages: Message[] = [
			userMsg(`LEADING_TOO_LARGE ${"h".repeat(195_000)}`, 1000),
			assistantMsg("DROP_ME", [], 2000),
			userMsg("NEWEST_USER", 3000),
		];
		const ctx = normalizeContext({ systemPrompt: "Teach carefully", tools: [quizTool], messages });
		seedResumableLink(chatId, ctx.messages);

		const { run, calls } = fakeSequence([
			{ conversationId: "conv-gemini-1", result: { status: "SUCCESS" } },
		]);

		const result = await createAntigravityStream(run, () => "/fake/agy")(hydrogenModel, ctx, { sessionId: chatId }).result();

		assert.equal(calls.length, 1);
		assert.equal(result.stopReason, "error");
		assert.match(result.errorMessage ?? "", /^This conversation is too large for the Antigravity CLI \(\d+ KB, limit 187 KB\)\. Compact the chat or choose another model\.$/);
		assert.equal(readLink(chatId), null);
	});

	// plan 035 part 4: dropping the last assistant message keeps the newest user message when that already fits, and a prompt exactly at the cap fits
	it("keeps the newest user message when dropping the last assistant message brings the prompt exactly to the cap", async () => {
		const chatId = trackChat("agy_retry_trimmed_exact_cap");
		const tail = userMsg("NEWEST_USER_MARKER", 3000);
		const fullCtx = (pad: number) => normalizeContext({ systemPrompt: "Teach carefully", tools: [quizTool], messages: [userMsg(`LEADING_MARKER ${"x".repeat(pad)}`, 1000), assistantMsg(`DROPPED_ASSISTANT ${"y".repeat(20_000)}`, [], 2000), tail] });
		const keptBytes = (pad: number) => {
			const full = fullCtx(pad);
			const conv = full.messages.filter((m) => m.role !== "system");
			const kept = toClaudeInput([conv[0]!, conv[2]!]);
			const whole = toClaudeInput(full.messages);
			return Buffer.byteLength(buildAntigravityPrompt({ ...kept, systemPrompt: whole.systemPrompt, tools: whole.tools }, (i, ext) => `img-${i}.${ext}`).prompt);
		};
		const pad = AGY_MAX_INPUT_BYTES - keptBytes(0);
		assert.equal(keptBytes(pad), AGY_MAX_INPUT_BYTES);
		const ctx = fullCtx(pad);
		seedResumableLink(chatId, ctx.messages);

		const { run, calls } = fakeSequence([
			{ conversationId: "conv-gemini-1", result: { status: "SUCCESS" } },
			{ conversationId: "conv-sonnet-exact", result: { status: "SUCCESS", structured_output: { text: "Exact cap answer", toolCalls: [] } } },
		]);

		const result = await createAntigravityStream(run, () => "/fake/agy")(hydrogenModel, ctx, { sessionId: chatId }).result();

		assert.equal(calls.length, 2);
		assert.equal(Buffer.byteLength(calls[1]!.prompt), AGY_MAX_INPUT_BYTES);
		assert.ok(calls[1]!.prompt.includes("NEWEST_USER_MARKER"));
		assert.equal(calls[1]!.prompt.includes("DROPPED_ASSISTANT"), false);
		assert.equal(result.stopReason, "stop");
		assert.equal(readLink(chatId), null);
	});

	// plan 035 part 4: a second unusable run on trimmed Sonnet retry ends with ANTIGRAVITY_NO_ANSWER and no link
	it("fails with ANTIGRAVITY_NO_ANSWER when trimmed Sonnet retry is also unusable", async () => {
		const chatId = trackChat("agy_retry_trimmed_both_unusable");
		const messages: Message[] = [
			userMsg("LEADING_CONTEXT_MARKER", 1000),
			assistantMsg(`OLDEST_ASSISTANT ${"j".repeat(70_000)}`, [], 2000),
			userMsg(`OLDEST_USER ${"k".repeat(70_000)}`, 3000),
			assistantMsg(`MIDDLE_ASSISTANT ${"m".repeat(70_000)}`, [], 4000),
			assistantMsg("NEWEST_ASSISTANT_MARKER", [], 5000),
			userMsg("NEWEST_USER_MARKER", 6000),
		];
		const ctx = normalizeContext({ systemPrompt: "Teach carefully", tools: [quizTool], messages });
		seedResumableLink(chatId, ctx.messages);

		const { run, calls } = fakeSequence([
			{ conversationId: "conv-gemini-1", result: { status: "SUCCESS" } },
			{ conversationId: "conv-sonnet-bad", result: { status: "SUCCESS" } },
		]);

		const result = await createAntigravityStream(run, () => "/fake/agy")(hydrogenModel, ctx, { sessionId: chatId }).result();

		assert.equal(calls.length, 2);
		assert.ok(Buffer.byteLength(calls[1]!.prompt) <= AGY_MAX_INPUT_BYTES);
		assert.equal(result.stopReason, "error");
		assert.equal(result.errorMessage, ANTIGRAVITY_NO_ANSWER);
		assert.equal(readLink(chatId), null);
	});

	// plan 035 part 4: stopping at <= AGY_MAX_INPUT_BYTES keeps a subsequent exchange when dropping an older one already hits the cap exactly
	it("stops trimming at exact cap without dropping a subsequent kept exchange", async () => {
		const chatId = trackChat("agy_retry_trimmed_exact_cap_keeps_next");
		const fullCtx = (pad: number) =>
			normalizeContext({
				systemPrompt: "Teach carefully",
				tools: [quizTool],
				messages: [
					userMsg(`LEADING_MARKER ${"x".repeat(pad)}`, 1000),
					assistantMsg(`DROPPED_ASSISTANT ${"y".repeat(20_000)}`, [], 2000),
					userMsg("DROPPED_USER", 2500),
					assistantMsg("KEPT_EXCHANGE_ASSISTANT", [], 3000),
					userMsg("NEWEST_USER_MARKER", 4000),
				],
			});
		const keptBytes = (pad: number) => {
			const full = fullCtx(pad);
			const conv = full.messages.filter((m) => m.role !== "system");
			const kept = toClaudeInput([conv[0]!, conv[3]!, conv[4]!]);
			const whole = toClaudeInput(full.messages);
			return Buffer.byteLength(buildAntigravityPrompt({ ...kept, systemPrompt: whole.systemPrompt, tools: whole.tools }, (i, ext) => `img-${i}.${ext}`).prompt);
		};
		const pad = AGY_MAX_INPUT_BYTES - keptBytes(0);
		assert.equal(keptBytes(pad), AGY_MAX_INPUT_BYTES);
		const ctx = fullCtx(pad);
		seedResumableLink(chatId, ctx.messages);

		const { run, calls } = fakeSequence([
			{ conversationId: "conv-gemini-1", result: { status: "SUCCESS" } },
			{ conversationId: "conv-sonnet-exact-next", result: { status: "SUCCESS", structured_output: { text: "Exact cap kept exchange", toolCalls: [] } } },
		]);

		const result = await createAntigravityStream(run, () => "/fake/agy")(hydrogenModel, ctx, { sessionId: chatId }).result();

		assert.equal(calls.length, 2);
		assert.equal(Buffer.byteLength(calls[1]!.prompt), AGY_MAX_INPUT_BYTES);
		assert.ok(calls[1]!.prompt.includes("KEPT_EXCHANGE_ASSISTANT"));
		assert.ok(calls[1]!.prompt.includes("NEWEST_USER_MARKER"));
		assert.equal(calls[1]!.prompt.includes("DROPPED_ASSISTANT"), false);
		assert.equal(calls[1]!.prompt.includes("DROPPED_USER"), false);
		assert.equal(result.stopReason, "stop");
		assert.equal(result.model, ANTIGRAVITY_FALLBACK_MODEL);
		assert.equal(readLink(chatId), null);
	});

	// plan 035 part 4: when the conversation ends with toolResult messages, dropping the preceding assistant message never leaves an orphaned toolResult
	it("fails with antigravityTooLargeMessage rather than sending an orphaned trailing toolResult", async () => {
		for (const trailingCount of [1, 2] as const) {
			const chatId = trackChat(`agy_retry_trimmed_trailing_tool_result_${trailingCount}`);
			const toolCalls = Array.from({ length: trailingCount }, (_, i) => ({
				id: `tc-last-${i}`,
				name: "quiz",
				arguments: { question: `LAST_Q_${i}` },
			}));
			const toolResults = toolCalls.map((call, i) =>
				toolResultMsg(call.id, "quiz", `SMALL_TRAILING_TOOL_RESULT_${i}`, 5000 + i * 100),
			);
			const messages: Message[] = [
				userMsg("LEADING_CONTEXT_MARKER", 1000),
				assistantMsg("OLD_ASSISTANT", [], 2000),
				userMsg("OLD_USER", 3000),
				assistantMsg(`LATEST_TOOL_ASSISTANT ${"t".repeat(195_000)}`, toolCalls, 4000),
				...toolResults,
			];
			const ctx = normalizeContext({ systemPrompt: "Teach carefully", tools: [quizTool], messages });
			const input = toClaudeInput(ctx.messages);
			const conv = ctx.messages.filter((m) => m.role !== "system");
			const sent = conv.findLastIndex((m) => m.role === "assistant");
			writeLink(chatId, {
				conversationId: "conv-gemini-1",
				fingerprint: fingerprint(input.systemPrompt, input.tools, conv.slice(0, sent)),
				model: hydrogenModel.id,
				messageCount: sent,
			});

			const { run, calls } = fakeSequence([
				{ conversationId: "conv-gemini-1", result: { status: "SUCCESS" } },
			]);

			const result = await createAntigravityStream(run, () => "/fake/agy")(hydrogenModel, ctx, { sessionId: chatId }).result();

			assert.equal(calls.length, 1);
			assert.equal(result.stopReason, "error");
			assert.match(result.errorMessage ?? "", /^This conversation is too large for the Antigravity CLI \(\d+ KB, limit 187 KB\)\. Compact the chat or choose another model\.$/);
			assert.equal(readLink(chatId), null);
		}
	});

	// plan 035 part 4: dropping an assistant tool call and its tool results still keeps a trailing non-toolResult user message
	it("drops an assistant tool call and its tool results when a newer user message remains", async () => {
		const chatId = trackChat("agy_retry_trimmed_tool_then_user");
		const messages: Message[] = [
			userMsg("LEADING_CONTEXT_MARKER", 1000),
			assistantMsg(`OLD_TOOL_ASSISTANT ${"u".repeat(195_000)}`, [{ id: "tc-old", name: "quiz", arguments: { question: "OLD_Q" } }], 2000),
			toolResultMsg("tc-old", "quiz", "OLD_TOOL_RESULT", 3000),
			userMsg("NEWEST_USER_AFTER_TOOL", 4000),
		];
		const ctx = normalizeContext({ systemPrompt: "Teach carefully", tools: [quizTool], messages });
		const input = toClaudeInput(ctx.messages);
		const conv = ctx.messages.filter((m) => m.role !== "system");
		const sent = conv.findLastIndex((m) => m.role === "assistant");
		writeLink(chatId, {
			conversationId: "conv-gemini-1",
			fingerprint: fingerprint(input.systemPrompt, input.tools, conv.slice(0, sent)),
			model: hydrogenModel.id,
			messageCount: sent,
		});

		const { run, calls } = fakeSequence([
			{ conversationId: "conv-gemini-1", result: { status: "SUCCESS" } },
			{ conversationId: "conv-sonnet-after-tool", result: { status: "SUCCESS", structured_output: { text: "Kept newest user", toolCalls: [] } } },
		]);

		const result = await createAntigravityStream(run, () => "/fake/agy")(hydrogenModel, ctx, { sessionId: chatId }).result();

		assert.equal(calls.length, 2);
		assert.ok(Buffer.byteLength(calls[1]!.prompt) <= AGY_MAX_INPUT_BYTES);
		assert.ok(calls[1]!.prompt.includes("LEADING_CONTEXT_MARKER"));
		assert.ok(calls[1]!.prompt.includes("NEWEST_USER_AFTER_TOOL"));
		assert.equal(calls[1]!.prompt.includes("OLD_TOOL_ASSISTANT"), false);
		assert.equal(calls[1]!.prompt.includes("OLD_TOOL_RESULT"), false);
		assert.equal(result.stopReason, "stop");
		assert.equal(result.model, ANTIGRAVITY_FALLBACK_MODEL);
		assert.equal(readLink(chatId), null);
	});
});
