import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import type { AgentMessage } from "@earendil-works/pi-agent-core";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-agy-gate-agrees-"));
const FAKE_BIN = path.join(TMP_DATA, "fake-agy.mjs");
const LOG_FILE = path.join(TMP_DATA, "agy-runs.jsonl");
const NEXT_FILE = path.join(TMP_DATA, "agy-next.json");

const FAKE_AGY_SOURCE = `#!${process.execPath}
import fs from "node:fs";

const args = process.argv.slice(2);
function argValue(flag) {
	const idx = args.indexOf(flag);
	return idx >= 0 ? args[idx + 1] : undefined;
}

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const raw = Buffer.concat(chunks).toString("utf8").trim();
const parsed = raw ? JSON.parse(raw) : {};
const prompt = parsed?.message?.content ?? "";
const isSummary = prompt.includes("session-compaction summarizer");
const convId = argValue("--conversation");
const model = argValue("--model");

const next = fs.existsSync(${JSON.stringify(NEXT_FILE)})
	? JSON.parse(fs.readFileSync(${JSON.stringify(NEXT_FILE)}, "utf8"))
	: {};

const entry = {
	kind: isSummary ? "summary" : "turn",
	resumed: Boolean(convId),
	conversationId: convId ?? null,
	model: model ?? null,
	promptBytes: Buffer.byteLength(prompt),
};
fs.appendFileSync(${JSON.stringify(LOG_FILE)}, JSON.stringify(entry) + "\\n");

const outConvId = convId ?? ("conv-fake-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6));
const inputTokens = isSummary ? 100 : (next.inputTokens ?? 45_000);
const outputTokens = isSummary ? 50 : 100;
const structuredOutput = isSummary
	? { text: "SUMMARY: compacted history.", toolCalls: [] }
	: (next.structuredOutput ?? { text: "Here is the next step.", toolCalls: [] });

process.stdout.write(JSON.stringify({ event: "init", conversation_id: outConvId }) + "\\n");
process.stdout.write(JSON.stringify({ event: "step_update", step_update: { usage: { input_tokens: inputTokens, output_tokens: outputTokens, cache_read_tokens: 0 } } }) + "\\n");
process.stdout.write(JSON.stringify({ event: "result", result: { status: "SUCCESS", structured_output: structuredOutput } }) + "\\n");
`;

fs.writeFileSync(FAKE_BIN, FAKE_AGY_SOURCE, { mode: 0o755 });

const ENV: Record<string, string | undefined> = process.env;
const PREV_NODE_ENV = process.env.NODE_ENV;
ENV.NODE_ENV = "development";
process.env.LH_DATA_DIR = TMP_DATA;
process.env.LH_AGY_BINARY = FAKE_BIN;

const { chatStore } = await import("../src/store/chats.ts");
const { settingsStore } = await import("../src/store/settings.ts");
const {
	fingerprint,
	readLink,
	removeWorkspace,
	writeLink,
} = await import("../src/agent/antigravity/link.ts");
const {
	AGY_COMPACT_AT_BYTES,
	projectedAntigravityRequestBytes,
} = await import("../src/agent/antigravity/request.ts");
const { piEngineForSpec } = await import("../src/agent/models.ts");
const { createProberAgent } = await import("../src/agent/teacher-agent.ts");
const { handleChatInput } = await import("../src/server/chat-handler.ts");
const { awaitCompaction } = await import("../src/server/compaction.ts");
const { getPluginAgentContributions, initializePlugins } = await import("../src/server/plugins.ts");
const { searchAvailable } = await import("../src/server/search.ts");
const { effectiveSettings, stores } = await import("../src/server/stores.ts");
const { isTurnRunning } = await import("../src/server/turn-liveness.ts");
const { ANTIGRAVITY_PROVIDER } = await import("../src/core/contracts/antigravity.ts");
const {
	activeCompactionOf,
	buildSubagentSteer,
	newUserMessage,
	toLlmMessages,
} = await import("../src/core/index.ts");
import type { LhMessage, SideChatThread } from "../src/core/index.ts";
const { savedSessionMemory } = await import("../src/server/session-query/evidence.ts");

const HYDROGEN_MODEL = "gemini-4-hydrogen";
const SONNET_MODEL = "claude-sonnet-5-5";
const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };

interface FakeRunLog {
	kind: "turn" | "summary";
	resumed: boolean;
	conversationId: string | null;
	model: string | null;
	promptBytes: number;
}

const createdChats: string[] = [];
function trackChat(chatId: string): string {
	createdChats.push(chatId);
	return chatId;
}

function setFakeNext(next: { inputTokens?: number; structuredOutput?: { text: string; toolCalls: Array<{ name: string; arguments: Record<string, unknown> }> } }) {
	fs.writeFileSync(NEXT_FILE, JSON.stringify(next));
}

function clearFakeLog() {
	fs.rmSync(LOG_FILE, { force: true });
}

function readFakeLog(): FakeRunLog[] {
	if (!fs.existsSync(LOG_FILE)) return [];
	return fs
		.readFileSync(LOG_FILE, "utf8")
		.trim()
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as FakeRunLog);
}

async function waitForTurn(chatId: string) {
	const deadline = Date.now() + 10_000;
	while (isTurnRunning(chatId)) {
		if (Date.now() > deadline) throw new Error(`Turn for ${chatId} timed out`);
		await new Promise((r) => setTimeout(r, 10));
	}
	await awaitCompaction(chatId);
}

function assistantMsg(id: string, text: string, totalTokens: number, model = HYDROGEN_MODEL): LhMessage {
	return {
		id,
		role: "assistant",
		content: [{ type: "text", text }],
		api: "antigravity-cli",
		provider: ANTIGRAVITY_PROVIDER,
		model,
		stopReason: "stop",
		timestamp: 2,
		usage: {
			input: Math.max(0, totalTokens - 100),
			output: 100,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens,
			cost: ZERO_COST,
		},
	} as unknown as LhMessage;
}

function failedAssistantMsg(id: string, text: string): LhMessage {
	return {
		id,
		role: "assistant",
		content: [{ type: "text", text }],
		api: "antigravity-cli",
		provider: ANTIGRAVITY_PROVIDER,
		model: HYDROGEN_MODEL,
		stopReason: "error",
		errorMessage: "Provider error",
		timestamp: 2,
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: ZERO_COST },
	} as unknown as LhMessage;
}

async function proberShapeFor(chatId: string, model: string) {
	const pluginContributions = await getPluginAgentContributions();
	const engine = piEngineForSpec({ provider: ANTIGRAVITY_PROVIDER, id: model }, true);
	const effective = effectiveSettings();
	const agent = createProberAgent(
		{
			chatId,
			chatStore,
			deliver: () => undefined,
			jobStore: stores.jobStore,
			spawn: () => undefined,
			searchAvailable,
		},
		{
			chatId,
			engine,
			pluginContributions,
			toolToggles: effective.agent.tools,
			sessionMemory: savedSessionMemory,
			promptSwitches: effective.agent.prompts,
		},
	);
	return { systemPrompt: agent.state.systemPrompt, tools: agent.state.tools };
}

/** A 150 KB prober chat [u1, a1] with a link the stream will resume from. */
async function seedResumable(chatId: string): Promise<LhMessage[]> {
	const u1 = newUserMessage("u1 " + "x".repeat(75_000));
	const a1 = assistantMsg("a1", "a1 " + "y".repeat(75_000), 45_000);
	chatStore.saveMessages(chatId, [u1, a1]);
	const shape = await proberShapeFor(chatId, HYDROGEN_MODEL);
	const llm = toLlmMessages([u1, a1] as readonly AgentMessage[]);
	writeLink(chatId, {
		conversationId: "conv-seeded",
		model: HYDROGEN_MODEL,
		messageCount: llm.length - 1,
		fingerprint: fingerprint(shape.systemPrompt, shape.tools, llm.slice(0, -1)),
	});
	return [u1, a1];
}

function writeSettings(model = HYDROGEN_MODEL, freeRecall = false) {
	settingsStore.writeSettings({
		version: 1,
		antigravity: { enabled: true },
		// The real catalog has no antigravity window; pin the model-window threshold (128k window minus reserve).
		compaction: { thresholdTokens: 112_000 },
		...(freeRecall ? { agent: { tools: { explain: true } } } : {}),
		graph: { enabled: false },
		models: { strong: { model: { provider: ANTIGRAVITY_PROVIDER, id: model } } },
	});
}

beforeEach(async () => {
	clearFakeLog();
	setFakeNext({});
	writeSettings(HYDROGEN_MODEL);
	await initializePlugins();
});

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

after(() => {
	if (PREV_NODE_ENV === undefined) delete ENV.NODE_ENV;
	else ENV.NODE_ENV = PREV_NODE_ENV;
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

describe("agy gate agrees with stream", () => {
	// plan 035 part 3: for a lesson turn on agy, the compaction gate's resumable verdict equals the stream's, and antigravityGateShape gives the same system prompt and tools as agentOpts
	it("plain turns: gate and stream agree on resume after initial full replay, and antigravityGateShape matches agentOpts", async () => {
		const chatId = trackChat(chatStore.createChat("gate-agrees-plain").id);
		await seedResumable(chatId);
		setFakeNext({ inputTokens: 45_000, structuredOutput: { text: "Reply 1.", toolCalls: [] } });

		const res1 = await handleChatInput(chatId, { type: "text", text: "Topic " + "x".repeat(20_000) });
		assert.equal(res1.status, 200);
		await waitForTurn(chatId);

		const log1 = readFakeLog();
		assert.equal(log1.filter((e) => e.kind === "summary").length, 0, "gate must agree turn 1 is resumable (no compaction)");
		assert.equal(log1.find((e) => e.kind === "turn")?.resumed, true, "stream resumes turn 1");
		assert.ok(readLink(chatId), "turn 1 writes link");

		clearFakeLog();
		setFakeNext({ inputTokens: 45_000, structuredOutput: { text: "Reply 2.", toolCalls: [] } });
		const res2 = await handleChatInput(chatId, { type: "text", text: "Follow-up 1" });
		assert.equal(res2.status, 200);
		await waitForTurn(chatId);

		const log2 = readFakeLog();
		assert.equal(log2.filter((e) => e.kind === "summary").length, 0, "gate must agree turn 2 is resumable (no compaction)");
		assert.equal(log2.find((e) => e.kind === "turn")?.resumed, true, "stream resumes turn 2");

		clearFakeLog();
		setFakeNext({ inputTokens: 45_000, structuredOutput: { text: "Reply 3.", toolCalls: [] } });
		const res3 = await handleChatInput(chatId, { type: "text", text: "Follow-up 2" });
		assert.equal(res3.status, 200);
		await waitForTurn(chatId);

		const log3 = readFakeLog();
		assert.equal(log3.filter((e) => e.kind === "summary").length, 0, "gate must agree turn 3 is resumable (no compaction)");
		assert.equal(log3.find((e) => e.kind === "turn")?.resumed, true, "stream resumes turn 3");
	});

	// plan 035 part 3: gate and stream agree on resume for a turn whose answer ends with a question that the learner answers (explain toolResult)
	it("explain toolResult: gate and stream agree on resume when a turn asks explain and the learner answers", async () => {
		const chatId = trackChat(chatStore.createChat("gate-agrees-explain").id);
		// The prober's free-recall question tool is "recall" (agent.tools.explain on).
		writeSettings(HYDROGEN_MODEL, true);
		await seedResumable(chatId);
		setFakeNext({
			inputTokens: 45_000,
			structuredOutput: {
				text: "Quick check.",
				toolCalls: [{ name: "recall", arguments: { question: "Why does it work?", correctAnswer: "Because of conservation." } }],
			},
		});

		const res1 = await handleChatInput(chatId, { type: "text", text: "Teach me " + "x".repeat(20_000) });
		assert.equal(res1.status, 200);
		await waitForTurn(chatId);

		const saved = chatStore.getChat(chatId)!.messages;
		const assistant = saved.findLast((m) => m.role === "assistant");
		const explainCall = assistant?.role === "assistant" ? assistant.content.find((b) => b.type === "toolCall" && b.name === "recall") : undefined;
		assert.ok(explainCall && explainCall.type === "toolCall");

		clearFakeLog();
		setFakeNext({ inputTokens: 45_000, structuredOutput: { text: "Good answer.", toolCalls: [] } });
		const res2 = await handleChatInput(chatId, {
			type: "answer",
			toolCallId: explainCall.id,
			answer: {
				kind: "explain",
				questionText: "Why does it work?",
				dontKnow: false,
				answers: [],
				text: "Because of conservation.",
				answeredAt: "2026-11-29T10:00:00.000Z",
			},
		});
		assert.equal(res2.status, 200);
		await waitForTurn(chatId);

		const log2 = readFakeLog();
		assert.equal(log2.filter((e) => e.kind === "summary").length, 0, "gate must agree explain answer turn is resumable");
		assert.equal(log2.find((e) => e.kind === "turn")?.resumed, true, "stream resumes explain answer turn");
	});

	// plan 035 part 3: gate and stream agree on resume for a turn with side-chat updates (side-question customs) recorded between turns
	it("side-question updates: gate and stream agree on resume when side-chat updates are recorded between turns", async () => {
		const chatId = trackChat(chatStore.createChat("gate-agrees-side").id);
		const seeded = await seedResumable(chatId);
		const assistant = seeded[1]!;
		const sideThreads: SideChatThread[] = [
			{
				id: "side-1",
				open: true,
				createdAt: "2026-11-29T10:00:00.000Z",
				anchor: {
					messageId: assistant.id,
					partId: `${assistant.id}-t0`,
					blockIndex: 0,
					blockText: "Main explanation.",
				},
				messages: [
					{ id: "sm-1", role: "user", text: "What is that term?", at: "2026-11-29T10:01:00.000Z" },
					{ id: "sm-2", role: "assistant", text: "It means X.", at: "2026-11-29T10:01:05.000Z" },
				],
			},
		];

		clearFakeLog();
		setFakeNext({ inputTokens: 45_000, structuredOutput: { text: "Continuing.", toolCalls: [] } });
		const res2 = await handleChatInput(
			chatId,
			{ type: "text", text: "Next question" },
			undefined,
			{ snapshot: () => sideThreads },
		);
		assert.equal(res2.status, 200);
		await waitForTurn(chatId);

		const log2 = readFakeLog();
		assert.equal(log2.filter((e) => e.kind === "summary").length, 0, "gate must agree side-update turn is resumable");
		assert.equal(log2.find((e) => e.kind === "turn")?.resumed, true, "stream resumes side-update turn");
	});

	// plan 035 part 3: gate and stream agree on resume for a turn with a delivered job brief (subagent-steer)
	it("subagent-steer: gate and stream agree on resume when a job brief is delivered via steers", async () => {
		const chatId = trackChat(chatStore.createChat("gate-agrees-steer").id);
		await seedResumable(chatId);

		const steer = buildSubagentSteer(
			{ id: "job-1", kind: "research", toolCallId: "call-res-1" },
			{ brief: "Found key fact A.", sources: [] } as never,
		) as unknown as LhMessage;

		clearFakeLog();
		setFakeNext({ inputTokens: 45_000, structuredOutput: { text: "Using the brief.", toolCalls: [] } });
		const res2 = await handleChatInput(chatId, { type: "steers", steers: [steer] });
		assert.equal(res2.status, 200);
		await waitForTurn(chatId);

		const log2 = readFakeLog();
		assert.equal(log2.filter((e) => e.kind === "summary").length, 0, "gate must agree subagent-steer turn is resumable");
		assert.equal(log2.find((e) => e.kind === "turn")?.resumed, true, "stream resumes subagent-steer turn");
	});

	// plan 035 part 3: retry turn applies its omissions at the gate and runs full replay by the byte rule
	it("retry turn: omits trailing failed reply, uses byte rule at the gate, and runs full replay in the stream", async () => {
		const chatId = trackChat(chatStore.createChat("gate-agrees-retry").id);
		// ~100 KB kept once the failed reply is omitted (plus the 24 KB tool reserve and the instructions): the gate must judge the omitted projection.
		const u1 = newUserMessage("u1 " + "x".repeat(40_000));
		const a1 = assistantMsg("a1", "a1 " + "y".repeat(20_000), 25_000);
		const u2 = newUserMessage("u2 " + "z".repeat(40_000));
		const a2Err = failedAssistantMsg("a2-err", "partial failure " + "w".repeat(25_000));
		chatStore.saveMessages(chatId, [u1, a1, u2, a2Err]);

		setFakeNext({ inputTokens: 20_000, structuredOutput: { text: "Recovered reply.", toolCalls: [] } });
		const res = await handleChatInput(chatId, { type: "retry" });
		assert.equal(res.status, 200, res.status === 200 ? undefined : await res.text());
		await waitForTurn(chatId);

		const log = readFakeLog();
		assert.equal(log.filter((e) => e.kind === "summary").length, 0, "omissions applied at the gate: projection is under 160 KB, no compaction");
		assert.equal(log.find((e) => e.kind === "turn")?.resumed, false, "retry runs full replay in stream");
	});

	// plan 035 part 3: projectMessages always projects saved messages plus the turn's new input even when no side updates are due
	it("with no side updates due, the gate projection includes the turn's new input", async () => {
		const chatId = trackChat(chatStore.createChat("gate-projects-next").id);
		const u1 = newUserMessage("u1 " + "x".repeat(30_000));
		const a1 = assistantMsg("a1", "a1 " + "y".repeat(65_000), 25_000);
		chatStore.saveMessages(chatId, [u1, a1]);
		const shape = await proberShapeFor(chatId, HYDROGEN_MODEL);
		assert.ok(
			projectedAntigravityRequestBytes(toLlmMessages([u1, a1] as readonly AgentMessage[]), shape.systemPrompt) <= AGY_COMPACT_AT_BYTES,
			"saved history alone must stay under 160 KB",
		);

		setFakeNext({ inputTokens: 40_000, structuredOutput: { text: "Reply after compact.", toolCalls: [] } });
		const res = await handleChatInput(chatId, { type: "text", text: "New input " + "n".repeat(45_000) });
		assert.equal(res.status, 200);
		await waitForTurn(chatId);

		const log = readFakeLog();
		assert.ok(log.some((e) => e.kind === "summary"), "saved (95 KB) + next (45 KB) > 160 KB must compact at the gate");
		assert.ok(activeCompactionOf(chatStore.getChat(chatId)!.messages), "compaction marker created");
	});

	// plan 035 part 3: resumable chat compacts by effectiveThresholdTokens at gate and post-turn kick, and the kept tail fits the byte budget so the next full replay is under 160 KB
	it("resumable chat at 170 KB / 45k tokens does not compact at the gate or post-turn kick; at ~115k tokens it compacts with byte-budget tail leaving next full replay under 160 KB", async () => {
		const chatId1 = trackChat(chatStore.createChat("gate-170kb-45k").id);
		const u1 = newUserMessage("u1 " + "x".repeat(75_000));
		const a1 = assistantMsg("a1", "a1 " + "y".repeat(75_000), 45_000);
		chatStore.saveMessages(chatId1, [u1, a1]);
		const shape1 = await proberShapeFor(chatId1, HYDROGEN_MODEL);
		const llm1 = toLlmMessages([u1, a1] as readonly AgentMessage[]);
		writeLink(chatId1, {
			conversationId: "conv-resumable-45k",
			model: HYDROGEN_MODEL,
			messageCount: llm1.length - 1,
			fingerprint: fingerprint(shape1.systemPrompt, shape1.tools, llm1.slice(0, -1)),
		});

		setFakeNext({ inputTokens: 45_000, structuredOutput: { text: "Still resumable.", toolCalls: [] } });
		const res1 = await handleChatInput(chatId1, { type: "text", text: "u2 " + "z".repeat(20_000) });
		assert.equal(res1.status, 200);
		await waitForTurn(chatId1);

		const log1 = readFakeLog();
		assert.equal(log1.filter((e) => e.kind === "summary").length, 0, "no compaction at gate or post-turn kick at 170 KB / 45k tokens");
		assert.equal(log1.find((e) => e.kind === "turn")?.resumed, true);
		assert.equal(activeCompactionOf(chatStore.getChat(chatId1)!.messages), null);

		clearFakeLog();
		const chatId2 = trackChat(chatStore.createChat("gate-115k").id);
		const m1 = newUserMessage("m1 " + "x".repeat(40_000));
		const r1 = assistantMsg("r1", "r1 " + "y".repeat(40_000), 20_000);
		const m2 = newUserMessage("m2 " + "x".repeat(40_000));
		const r2 = assistantMsg("r2", "r2 " + "y".repeat(40_000), 45_000);
		const m3 = newUserMessage("m3 " + "x".repeat(20_000));
		const r3 = assistantMsg("r3", "r3 " + "y".repeat(20_000), 115_000);
		const msgs2 = [m1, r1, m2, r2, m3, r3];
		chatStore.saveMessages(chatId2, msgs2);
		const shape2 = await proberShapeFor(chatId2, HYDROGEN_MODEL);
		const llm2 = toLlmMessages(msgs2 as readonly AgentMessage[]);
		writeLink(chatId2, {
			conversationId: "conv-resumable-115k",
			model: HYDROGEN_MODEL,
			messageCount: llm2.length - 1,
			fingerprint: fingerprint(shape2.systemPrompt, shape2.tools, llm2.slice(0, -1)),
		});

		setFakeNext({ inputTokens: 20_000, structuredOutput: { text: "After compaction.", toolCalls: [] } });
		const res2 = await handleChatInput(chatId2, { type: "text", text: "Follow-up after 115k" });
		assert.equal(res2.status, 200);
		await waitForTurn(chatId2);

		const log2 = readFakeLog();
		assert.ok(log2.some((e) => e.kind === "summary"), "115k tokens triggers compaction at gate");
		const turn2 = log2.find((e) => e.kind === "turn");
		assert.ok(turn2);
		assert.equal(turn2.resumed, false, "compaction ends resumable stretch, next turn is full replay");
		assert.ok(turn2.promptBytes <= AGY_COMPACT_AT_BYTES, `next full replay (${turn2.promptBytes} B) must be under 160 KB`);
		assert.ok(activeCompactionOf(chatStore.getChat(chatId2)!.messages));
	});

	// plan 035 part 3: at the turn gate resumable also requires a message after the stored reply (sent + 1 < conversation.length)
	it("turn gate: a link whose stored reply is the last message of the projection is not resumable (byte rule, full replay)", async () => {
		const chatId = trackChat(chatStore.createChat("gate-sent-plus-one").id);
		const u1 = newUserMessage("u1 " + "x".repeat(75_000));
		const a1 = assistantMsg("a1", "a1 " + "y".repeat(75_000), 45_000);
		chatStore.saveMessages(chatId, [u1, a1]);
		const shape = await proberShapeFor(chatId, HYDROGEN_MODEL);
		const llm = toLlmMessages([u1, a1] as readonly AgentMessage[]);
		// sent = 2: the projection (u1, a1, new input) has no message after index 2.
		writeLink(chatId, {
			conversationId: "conv-no-new-message",
			model: HYDROGEN_MODEL,
			messageCount: llm.length,
			fingerprint: fingerprint(shape.systemPrompt, shape.tools, llm),
		});

		setFakeNext({ inputTokens: 20_000, structuredOutput: { text: "Compacted first.", toolCalls: [] } });
		const res = await handleChatInput(chatId, { type: "text", text: "u2 " + "z".repeat(20_000) });
		assert.equal(res.status, 200);
		await waitForTurn(chatId);

		const log = readFakeLog();
		assert.ok(log.some((e) => e.kind === "summary"), "not resumable: 160 KB byte rule compacts before the turn");
		assert.equal(log.find((e) => e.kind === "turn")?.resumed, false);
	});

	// plan 035 part 3: not resumable (model change, Sonnet-written link, or no link) compacts by the 160 KB byte rule before the turn
	it("same 170 KB / 45k tokens chat with changed model, Sonnet-written link, or no link compacts by byte rule before the turn", async () => {
		for (const reason of ["model-change", "sonnet-link", "no-link"] as const) {
			clearFakeLog();
			const chatId = trackChat(chatStore.createChat(`gate-byte-${reason}`).id);
			const u1 = newUserMessage("u1 " + "x".repeat(75_000));
			const a1 = assistantMsg("a1", "a1 " + "y".repeat(75_000), 45_000, reason === "sonnet-link" ? SONNET_MODEL : HYDROGEN_MODEL);
			chatStore.saveMessages(chatId, [u1, a1]);
			const linkModel = reason === "sonnet-link" ? SONNET_MODEL : HYDROGEN_MODEL;
			if (reason !== "no-link") {
				const shape = await proberShapeFor(chatId, linkModel);
				const llm = toLlmMessages([u1, a1] as readonly AgentMessage[]);
				writeLink(chatId, {
					conversationId: `conv-${reason}`,
					model: linkModel,
					messageCount: llm.length - 1,
					fingerprint: fingerprint(shape.systemPrompt, shape.tools, llm.slice(0, -1)),
				});
			}
			if (reason === "model-change") {
				chatStore.saveSettings(chatId, { model: { provider: ANTIGRAVITY_PROVIDER, id: SONNET_MODEL } });
			}

			setFakeNext({ inputTokens: 20_000, structuredOutput: { text: "Compacted first.", toolCalls: [] } });
			const res = await handleChatInput(chatId, { type: "text", text: "u2 " + "z".repeat(20_000) });
			assert.equal(res.status, 200);
			await waitForTurn(chatId);

			const log = readFakeLog();
			assert.ok(log.some((e) => e.kind === "summary"), `${reason}: must compact by byte rule before the turn`);
			assert.equal(log.find((e) => e.kind === "turn")?.resumed, false, `${reason}: stream must run full replay`);
		}
	});

	// plan 035 part 3: projectMessages keeps the early return when a question remains unresolved after the new input (e.g., sibling parallel question)
	it("parallel pending questions: gate does not project new input or compact while a sibling question remains unresolved", async () => {
		const chatId = trackChat(chatStore.createChat("gate-unresolved-sibling").id);
		writeSettings(HYDROGEN_MODEL, true);
		const u1 = newUserMessage("u1 " + "x".repeat(40_000));
		const a1 = {
			id: "a1",
			role: "assistant",
			content: [
				{ type: "text", text: "a1 " + "y".repeat(60_000) },
				{ type: "toolCall", id: "call-q1", name: "recall", arguments: { question: "Q1?", correctAnswer: "A1" } },
				{ type: "toolCall", id: "call-q2", name: "recall", arguments: { question: "Q2?", correctAnswer: "A2" } },
			],
			api: "antigravity-cli",
			provider: ANTIGRAVITY_PROVIDER,
			model: HYDROGEN_MODEL,
			stopReason: "toolUse",
			timestamp: 2,
			usage: { input: 24_900, output: 100, cacheRead: 0, cacheWrite: 0, totalTokens: 25_000, cost: ZERO_COST },
		} as unknown as LhMessage;
		chatStore.saveMessages(chatId, [u1, a1]);
		const shape = await proberShapeFor(chatId, HYDROGEN_MODEL);
		assert.ok(
			projectedAntigravityRequestBytes(toLlmMessages([u1, a1] as readonly AgentMessage[]), shape.systemPrompt) <= AGY_COMPACT_AT_BYTES,
			"saved history alone must stay under 160 KB",
		);

		const res = await handleChatInput(chatId, {
			type: "answer",
			toolCallId: "call-q1",
			answer: {
				kind: "explain",
				questionText: "Q1?",
				dontKnow: false,
				answers: [],
				text: "Answer " + "a".repeat(50_000),
				answeredAt: "2026-11-29T10:00:00.000Z",
			},
		});
		assert.equal(res.status, 200);
		await waitForTurn(chatId);

		const log = readFakeLog();
		assert.equal(log.filter((e) => e.kind === "summary").length, 0, "unresolved sibling question keeps early return in projectMessages (no compaction)");
		assert.equal(activeCompactionOf(chatStore.getChat(chatId)!.messages), null);
	});
});
