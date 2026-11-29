import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-break-compaction-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { chatStore } = await import("../src/store/chats.ts");
const {
	BREAK_COMPACTION_FACTOR,
	awaitCompaction,
	ensureCompacted,
	kickCompaction,
	projectedContextTokens,
} = await import("../src/server/compaction.ts");
import type { CompactionDeps } from "../src/server/compaction.ts";
import type { Api, AssistantMessage, SimpleStreamOptions, StreamFunction } from "@earendil-works/pi-ai";
const {
	BREAK_DEFAULTS,
	activeCompactionOf,
	breakState,
	breakTimings,
	newBreakEndedMessage,
	newBreakNoteMessage,
	newBreakSkippedMessage,
	newBreakTakenMessage,
	newPassStartMessage,
	newUserMessage,
} = await import("../src/core/index.ts");
import type { LhMessage, PlanTree } from "../src/core/index.ts";

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

const THRESHOLD_TOKENS = 100_000;
const NOW = 10_000;

const bigUser = (label: string, kb = 100): LhMessage =>
	({ ...newUserMessage(`${label}: ${"x".repeat(kb * 1024)}`), timestamp: 500 });

const assistantWithUsage = (id: string, totalTokens: number, timestamp = 2_500): LhMessage =>
	({
		id,
		role: "assistant",
		provider: "faux",
		api: "openai-responses",
		model: "test",
		content: [{ type: "text", text: "Re-orienting: we are on the next topic." }],
		stopReason: "stop",
		usage: {
			input: totalTokens - 100,
			output: 100,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		timestamp,
	}) as never;

const suggestBreakCall = (toolCallId: string): LhMessage[] => [
	{
		id: `a_suggest_${toolCallId}`,
		role: "assistant",
		content: [
			{ type: "toolCall", id: toolCallId, name: "suggest_break", arguments: { requestedBy: "window" } },
		],
		timestamp: 1_000,
	} as never,
	{
		id: `r_suggest_${toolCallId}`,
		role: "toolResult",
		toolCallId,
		toolName: "suggest_break",
		content: [{ type: "text", text: "ok" }],
		details: { ok: true },
		isError: false,
		timestamp: 1_001,
	} as never,
];

function buildMessages(
	breakMode: "none" | "taken" | "ended" | "skipped",
	contextTokens: number,
): LhMessage[] {
	const base: LhMessage[] = [bigUser("m1"), bigUser("m2"), bigUser("m3")];
	const callId = "call_break_1";
	if (breakMode === "taken") {
		base.push(
			...suggestBreakCall(callId),
			newBreakTakenMessage(callId, 5, 2_000),
			newBreakNoteMessage("return", "return note", undefined, 2_000),
		);
	} else if (breakMode === "ended") {
		base.push(
			...suggestBreakCall(callId),
			newBreakTakenMessage(callId, 5, 2_000),
			newBreakEndedMessage(callId, 300_000, "back", 2_200),
		);
	} else if (breakMode === "skipped") {
		base.push(
			...suggestBreakCall(callId),
			newBreakSkippedMessage(callId, 2_000),
		);
	}
	base.push(assistantWithUsage("a_return", contextTokens, 2_500));
	return base;
}

function factorForRecord(messages: readonly LhMessage[]): number {
	const state = breakState(messages, undefined, breakTimings(BREAK_DEFAULTS), true, NOW);
	return state.latest?.outcome === "taken" ? BREAK_COMPACTION_FACTOR : 1;
}

let summarizeCalls = 0;
const depsOf = (chatId: string, thresholdTokens = THRESHOLD_TOKENS): CompactionDeps => ({
	chatStore,
	engine: { model: { provider: "faux", id: "test", contextWindow: 1_000_000 } } as never,
	modelId: "faux:test",
	kind: "teach",
	thresholdTokens,
	systemPromptTokens: 100,
	summarize: async () => {
		summarizeCalls++;
		return {
			summary: `SUMMARY #${summarizeCalls}: break compaction.`,
			usage: {
				input: 1_000,
				output: 200,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 1_200,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
		};
	},
});

describe("break compaction (plan 027 part 3)", () => {
	// plan 027 part 3: BREAK_COMPACTION_FACTOR = 0.7
	it("exports BREAK_COMPACTION_FACTOR as 0.7", () => {
		assert.equal(BREAK_COMPACTION_FACTOR, 0.7);
	});

	// plan 027 part 3: taken break + context at 75 % of the threshold -> compaction runs after the return turn
	it("runs compaction during a taken break when context is at 75 % of the threshold", async () => {
		const chat = chatStore.createChat("break-compact: taken 75%");
		const messages = buildMessages("taken", 75_000);
		chatStore.saveMessages(chat.id, messages);
		assert.equal(projectedContextTokens(messages, 100), 75_000);

		const before = summarizeCalls;
		kickCompaction(() => depsOf(chat.id), chat.id, factorForRecord(messages));
		await awaitCompaction(chat.id);

		const after = chatStore.getChat(chat.id)!.messages;
		const marker = activeCompactionOf(after);
		assert.equal(summarizeCalls, before + 1);
		assert.ok(marker, "compaction marker appended during taken break at 75 %");
		assert.equal(marker.details.tokensBefore, 75_000);
	});

	// plan 027 part 3: below 70 % nothing happens
	it("does not compact during a taken break when context is at 60 % of the threshold", async () => {
		const chat = chatStore.createChat("break-compact: taken 60%");
		const messages = buildMessages("taken", 60_000);
		chatStore.saveMessages(chat.id, messages);

		const before = summarizeCalls;
		kickCompaction(() => depsOf(chat.id), chat.id, factorForRecord(messages));
		await awaitCompaction(chat.id);

		assert.equal(summarizeCalls, before);
		assert.equal(activeCompactionOf(chatStore.getChat(chat.id)!.messages), null);
	});

	// plan 027 part 3: compaction starts once projected context is above 70 % of thresholdTokens
	it("does not compact during a taken break when context is at exactly 70 % of the threshold", async () => {
		const chat = chatStore.createChat("break-compact: taken 70%");
		const messages = buildMessages("taken", 70_000);
		chatStore.saveMessages(chat.id, messages);

		const before = summarizeCalls;
		kickCompaction(() => depsOf(chat.id), chat.id, factorForRecord(messages));
		await awaitCompaction(chat.id);

		assert.equal(summarizeCalls, before);
		assert.equal(activeCompactionOf(chatStore.getChat(chat.id)!.messages), null);
	});

	// plan 027 part 3: no break at 75 % -> none
	it("does not compact outside a break when context is at 75 % of the threshold", async () => {
		const chat = chatStore.createChat("break-compact: no break 75%");
		const messages = buildMessages("none", 75_000);
		chatStore.saveMessages(chat.id, messages);

		const before = summarizeCalls;
		const factor = factorForRecord(messages);
		assert.equal(factor, 1);
		kickCompaction(() => depsOf(chat.id), chat.id, factor);
		await awaitCompaction(chat.id);

		assert.equal(summarizeCalls, before);
		assert.equal(activeCompactionOf(chatStore.getChat(chat.id)!.messages), null);
	});

	// plan 027 part 3: ended or skipped break at 75 % -> none
	it("does not compact after an ended or skipped break when context is at 75 % of the threshold", async () => {
		for (const mode of ["ended", "skipped"] as const) {
			const chat = chatStore.createChat(`break-compact: ${mode} 75%`);
			const messages = buildMessages(mode, 75_000);
			chatStore.saveMessages(chat.id, messages);

			const before = summarizeCalls;
			const factor = factorForRecord(messages);
			assert.equal(factor, 1, `${mode} break is not a taken break`);
			kickCompaction(() => depsOf(chat.id), chat.id, factor);
			await awaitCompaction(chat.id);

			assert.equal(summarizeCalls, before);
			assert.equal(activeCompactionOf(chatStore.getChat(chat.id)!.messages), null);
		}
	});

	// plan 027 part 3: at 105 % outside a break -> runs as today
	it("compacts outside a break when context is at 105 % of the threshold", async () => {
		const chat = chatStore.createChat("break-compact: no break 105%");
		const messages = buildMessages("none", 105_000);
		chatStore.saveMessages(chat.id, messages);

		const before = summarizeCalls;
		kickCompaction(() => depsOf(chat.id), chat.id);
		await awaitCompaction(chat.id);

		assert.equal(summarizeCalls, before + 1);
		assert.ok(activeCompactionOf(chatStore.getChat(chat.id)!.messages));
	});

	// plan 027 part 3: ensureCompacted takes an optional thresholdFactor (default 1)
	it("honors thresholdFactor in ensureCompacted", async () => {
		const chat75Default = chatStore.createChat("break-compact: ensure 75% default");
		chatStore.saveMessages(chat75Default.id, buildMessages("taken", 75_000));
		const beforeDefault = summarizeCalls;
		await ensureCompacted(depsOf(chat75Default.id), chat75Default.id);
		assert.equal(summarizeCalls, beforeDefault);
		assert.equal(activeCompactionOf(chatStore.getChat(chat75Default.id)!.messages), null);

		const chat60Factor = chatStore.createChat("break-compact: ensure 60% factor");
		chatStore.saveMessages(chat60Factor.id, buildMessages("taken", 60_000));
		await ensureCompacted(depsOf(chat60Factor.id), chat60Factor.id, BREAK_COMPACTION_FACTOR);
		assert.equal(summarizeCalls, beforeDefault);
		assert.equal(activeCompactionOf(chatStore.getChat(chat60Factor.id)!.messages), null);

		const chat75Factor = chatStore.createChat("break-compact: ensure 75% factor");
		chatStore.saveMessages(chat75Factor.id, buildMessages("taken", 75_000));
		await ensureCompacted(depsOf(chat75Factor.id), chat75Factor.id, BREAK_COMPACTION_FACTOR);
		assert.equal(summarizeCalls, beforeDefault + 1);
		assert.ok(activeCompactionOf(chatStore.getChat(chat75Factor.id)!.messages));
	});

	// plan 027 part 3: a due unit cut runs as today regardless of size
	it("still runs a due unit cut during a taken break even when context is below 70 %", async () => {
		const chat = chatStore.createChat("break-compact: due unit cut at 60%");
		const tree: PlanTree = {
			version: 1,
			nodes: [
				{ id: "n1", title: "Node 1" },
				{ id: "n2", title: "Node 2" },
			],
			edges: [{ from: "n1", to: "n2" }],
			units: [
				{ id: "u1", title: "Unit 1", nodeIds: ["n1"] },
				{ id: "u2", title: "Unit 2", nodeIds: ["n2"] },
			],
		};
		chatStore.saveTree(chat.id, tree);
		const teach = (nodeId: string, callId: string, at: number): LhMessage[] => [
			{
				id: `a_teach_${nodeId}`,
				role: "assistant",
				content: [{ type: "toolCall", id: callId, name: "explain", arguments: { nodeId } }],
				timestamp: at,
			} as never,
			{
				id: `r_teach_${nodeId}`,
				role: "toolResult",
				toolCallId: callId,
				toolName: "explain",
				content: [{ type: "text", text: "ok" }],
				isError: false,
				timestamp: at + 1,
			} as never,
		];
		const messages: LhMessage[] = [
			bigUser("m1", 10),
			...teach("n1", "call_u1", 600),
			...teach("n2", "call_u2", 700),
			...suggestBreakCall("call_break_ucut"),
			newBreakTakenMessage("call_break_ucut", 5, 2_000),
			newBreakNoteMessage("return", "return note", undefined, 2_000),
			assistantWithUsage("a_return_ucut", 60_000, 2_500),
		];
		chatStore.saveMessages(chat.id, messages);

		const deps: CompactionDeps = {
			...depsOf(chat.id),
			summarize: async () => ({
				summary: JSON.stringify({ learnerWide: "steady", commitments: "", nodes: [{ nodeId: "n1", learned: "covered", errorsCorrected: "", openPoints: "" }] }),
				usage: {
					input: 500,
					output: 100,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: 600,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				},
			}),
		};
		kickCompaction(() => deps, chat.id, BREAK_COMPACTION_FACTOR);
		await awaitCompaction(chat.id);

		const after = chatStore.getChat(chat.id)!.messages;
		assert.ok(after.some((m) => m.role === "custom" && m.customType === "lesson-record"), "unit cut produced a lesson-record");
		assert.equal(activeCompactionOf(after), null, "ordinary compaction did not run at 60 %");
	});

	// plan 027 part 3: a due unit cut or pass cut runs as today regardless of size
	it("still runs a due pass cut during a taken break even when context is below 70 %", async () => {
		const chat = chatStore.createChat("break-compact: due pass cut at 60%");
		const tree: PlanTree = {
			version: 1,
			nodes: [{ id: "n1", title: "Node 1" }],
			edges: [],
			units: [{ id: "u1", title: "Unit 1", nodeIds: ["n1"] }],
		};
		chatStore.saveTree(chat.id, tree);
		const taught: LhMessage = {
			id: "a_teach_n1",
			role: "assistant",
			content: [{ type: "toolCall", id: "call_q1", name: "explain", arguments: { nodeId: "n1" } }],
			timestamp: 600,
		} as never;
		const taughtResult: LhMessage = {
			id: "r_teach_n1",
			role: "toolResult",
			toolCallId: "call_q1",
			toolName: "explain",
			content: [{ type: "text", text: "ok" }],
			isError: false,
			timestamp: 601,
		} as never;
		const messages: LhMessage[] = [
			bigUser("m1", 10),
			taught,
			taughtResult,
			newPassStartMessage("detail", 700),
			...suggestBreakCall("call_break_cut"),
			newBreakTakenMessage("call_break_cut", 5, 2_000),
			newBreakNoteMessage("return", "return note", undefined, 2_000),
			assistantWithUsage("a_return_cut", 60_000, 2_500),
		];
		chatStore.saveMessages(chat.id, messages);

		const deps: CompactionDeps = {
			...depsOf(chat.id),
			summarize: async () => ({
				summary: JSON.stringify({ learnerWide: "steady", commitments: "", nodes: [{ nodeId: "n1", learned: "covered", errorsCorrected: "", openPoints: "" }] }),
				usage: {
					input: 500,
					output: 100,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: 600,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				},
			}),
		};
		kickCompaction(() => deps, chat.id, BREAK_COMPACTION_FACTOR);
		await awaitCompaction(chat.id);

		const after = chatStore.getChat(chat.id)!.messages;
		assert.ok(after.some((m) => m.role === "custom" && m.customType === "lesson-record"), "pass cut produced a lesson-record");
		assert.equal(activeCompactionOf(after), null, "ordinary compaction did not run at 60 %");
	});
});

describe("break compaction thresholds and chat-handler integration", () => {
	it("does not compact in ensureCompacted when context is at exactly 70 % during a taken break", async () => {
		const chat = chatStore.createChat("break-compact: ensure 70% factor");
		chatStore.saveMessages(chat.id, buildMessages("taken", 70_000));
		const before = summarizeCalls;
		await ensureCompacted(depsOf(chat.id), chat.id, BREAK_COMPACTION_FACTOR);
		assert.equal(summarizeCalls, before);
		assert.equal(activeCompactionOf(chatStore.getChat(chat.id)!.messages), null);
	});

	it("defaults kickCompaction thresholdFactor to 1 when omitted", async () => {
		const chat = chatStore.createChat("break-compact: kick default factor 75%");
		chatStore.saveMessages(chat.id, buildMessages("none", 75_000));
		const before = summarizeCalls;
		kickCompaction(() => depsOf(chat.id), chat.id);
		await awaitCompaction(chat.id);
		assert.equal(summarizeCalls, before);
		assert.equal(activeCompactionOf(chatStore.getChat(chat.id)!.messages), null);
	});

	it("passes BREAK_COMPACTION_FACTOR in chat-handler onFinish only during a taken break", async () => {
		const { createAssistantMessageEventStream, createFauxCore, createProvider, fauxAssistantMessage } = await import("@earendil-works/pi-ai");
		const { piModels } = await import("../src/agent/models.ts");
		const { handleChatInput } = await import("../src/server/chat-handler.ts");
		const { stores } = await import("../src/server/stores.ts");
		const { isTurnRunning } = await import("../src/server/turn-liveness.ts");

		const faux = createFauxCore({});
		const baseModel = faux.getModel();
		const providerId = "faux-break-compaction-handler";
		const modelId = "faux-model";
		let calls = 0;
		const streamFn: StreamFunction<Api, SimpleStreamOptions> = (model) => {
			calls++;
			const stream = createAssistantMessageEventStream();
			const isSummary = calls % 2 === 0;
			const text = isSummary ? "Break compaction summary." : "Re-orienting: let us continue.";
			const msg: AssistantMessage = {
				...fauxAssistantMessage(text),
				api: model.api,
				provider: model.provider,
				model: model.id,
				usage: {
					input: isSummary ? 1_000 : 74_900,
					output: 100,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: isSummary ? 1_100 : 75_000,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				},
			};
			queueMicrotask(() => {
				stream.push({ type: "start", partial: msg });
				stream.push({ type: "text_start", contentIndex: 0, partial: msg });
				stream.push({ type: "text_delta", contentIndex: 0, delta: text, partial: msg });
				stream.push({ type: "text_end", contentIndex: 0, content: text, partial: msg });
				stream.push({ type: "done", reason: "stop", message: msg });
				stream.end();
			});
			return stream;
		};

		piModels().setProvider(
			createProvider({
				id: providerId,
				name: "Faux Break Compaction",
				auth: { apiKey: { name: "Faux key", resolve: async () => ({ auth: {}, source: "test" }) } },
				models: [{ ...baseModel, id: modelId, provider: providerId, contextWindow: 1_000_000 }],
				api: { stream: streamFn, streamSimple: streamFn },
			}),
		);

		const env: Record<string, string | undefined> = process.env;
		const originalNodeEnv = env.NODE_ENV;
		env.NODE_ENV = "development";
		try {
			stores.settingsStore.writeSettings({
				version: 1,
				breaks: { enabled: true, lengthMinutes: 10 },
				compaction: { thresholdTokens: THRESHOLD_TOKENS },
				graph: { enabled: false },
			});

			const takenChat = stores.chatStore.createChat("handler break-compact: taken 75%");
			stores.chatStore.saveSettings(takenChat.id, { model: { provider: providerId, id: modelId } });
			const t0 = Date.now() - 60_000;
			const atTime = (m: LhMessage, timestamp: number): LhMessage => ({ ...m, timestamp }) as LhMessage;
			stores.chatStore.saveMessages(takenChat.id, [
				atTime(bigUser("m1", 50), t0),
				atTime(bigUser("m2", 50), t0 + 1),
				atTime(bigUser("m3", 50), t0 + 2),
				assistantWithUsage("a_seed_taken", 75_000, t0 + 800),
				...suggestBreakCall("call_handler_take").map((m, i) => atTime(m, t0 + 1_000 + i)),
			]);
			const takenRes = await handleChatInput(takenChat.id, { type: "break-take", toolCallId: "call_handler_take" });
			assert.equal(takenRes.status, 200, await takenRes.clone().text());
			const deadline1 = Date.now() + 5_000;
			while ((calls === 0 || isTurnRunning(takenChat.id)) && Date.now() < deadline1) {
				await new Promise((r) => setTimeout(r, 10));
			}
			await awaitCompaction(takenChat.id);
			assert.equal(calls, 2, "taken break at 75 % triggers background compaction after return turn");
			assert.ok(activeCompactionOf(stores.chatStore.getChat(takenChat.id)!.messages));

			calls = 0;
			const normalChat = stores.chatStore.createChat("handler break-compact: none 75%");
			stores.chatStore.saveSettings(normalChat.id, { model: { provider: providerId, id: modelId } });
			stores.chatStore.saveMessages(normalChat.id, [
				bigUser("m1", 50),
				bigUser("m2", 50),
				bigUser("m3", 50),
				assistantWithUsage("a_seed_none", 75_000, 800),
			]);
			const normalRes = await handleChatInput(normalChat.id, { type: "text", text: "Continue" });
			assert.equal(normalRes.status, 200);
			const deadline2 = Date.now() + 5_000;
			while ((calls === 0 || isTurnRunning(normalChat.id)) && Date.now() < deadline2) {
				await new Promise((r) => setTimeout(r, 10));
			}
			await awaitCompaction(normalChat.id);
			assert.equal(calls, 1, "non-break turn at 75 % does not compact");
			assert.equal(activeCompactionOf(stores.chatStore.getChat(normalChat.id)!.messages), null);
		} finally {
			if (originalNodeEnv === undefined) delete env.NODE_ENV;
			else env.NODE_ENV = originalNodeEnv;
			piModels().deleteProvider(providerId);
		}
	});
});
