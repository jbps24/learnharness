import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import { newBreakEndedMessage, newBreakSkippedMessage, newBreakTakenMessage, newUserMessage, type LhMessage } from "../src/core/native-messages.ts";

let tmpDir: string;
let GET: typeof import("../app/api/jobs/route.ts").GET;
let stores: typeof import("../src/server/index.ts").stores;
let beginTurn: typeof import("../src/server/turn-liveness.ts").beginTurn;
let endTurn: typeof import("../src/server/turn-liveness.ts").endTurn;
let ensureCompacted: typeof import("../src/server/compaction.ts").ensureCompacted;
let compactionInFlight: typeof import("../src/server/compaction.ts").compactionInFlight;
let deliverJobResult: typeof import("../src/server/jobs.ts").deliverJobResult;
let discardChatDeliveries: typeof import("../src/server/jobs.ts").discardChatDeliveries;
let setTurnRunner: typeof import("../src/server/jobs.ts").setTurnRunner;
let listJobs: typeof import("../src/server/jobs.ts").listJobs;
let isTurnRunning: typeof import("../src/server/turn-liveness.ts").isTurnRunning;
let buildSubagentSteer: typeof import("../src/core/contracts.ts").buildSubagentSteer;

before(async () => {
	process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";
	tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-break-prep-route-"));
	process.env.LH_DATA_DIR = tmpDir;
	({ GET } = await import("../app/api/jobs/route.ts"));
	({ stores } = await import("../src/server/index.ts"));
	({ beginTurn, endTurn, isTurnRunning } = await import("../src/server/turn-liveness.ts"));
	({ ensureCompacted, compactionInFlight } = await import("../src/server/compaction.ts"));
	({ deliverJobResult, discardChatDeliveries, setTurnRunner, listJobs } = await import("../src/server/jobs.ts"));
	({ buildSubagentSteer } = await import("../src/core/contracts.ts"));
});

after(() => {
	fs.rmSync(tmpDir, { recursive: true, force: true });
});

function offerMessages(callId: string, now = Date.now()): LhMessage[] {
	return [
		{ ...newUserMessage("hi"), id: "u1", timestamp: now - 10_000 },
		{
			id: `a_${callId}`,
			role: "assistant",
			content: [{ type: "toolCall", id: callId, name: "suggest_break", arguments: { requestedBy: "window" } }],
			stopReason: "toolUse",
			timestamp: now - 2000,
		} as never,
		{
			id: `r_${callId}`,
			role: "toolResult",
			toolCallId: callId,
			toolName: "suggest_break",
			content: [{ type: "text", text: "ok" }],
			details: { ok: true },
			isError: false,
			timestamp: now - 1500,
		} as never,
	];
}

async function getJobs(chatId: string): Promise<Record<string, unknown>> {
	const res = await GET(new Request(`http://test/api/jobs?chatId=${chatId}`));
	assert.equal(res.status, 200);
	return (await res.json()) as Record<string, unknown>;
}

describe("GET /api/jobs breakPrep", () => {
	// plan 028 part 1: jobs GET carries breakPrep during a taken break (preparing while turn runs)
	it("carries breakPrep \"preparing\" during a taken break while a turn is running", async () => {
		const chat = stores.chatStore.createChat("Taken turn running");
		const now = Date.now();
		stores.chatStore.saveMessages(chat.id, [...offerMessages("call_turn", now), newBreakTakenMessage("call_turn", 10, now - 1000)]);
		assert.equal(beginTurn(chat.id), true);
		try {
			const body = await getJobs(chat.id);
			assert.equal(body.turnInFlight, true);
			assert.equal(body.breakPrep, "preparing");
		} finally {
			endTurn(chat.id);
		}
	});

	// plan 028 part 1: jobs GET carries breakPrep during a taken break (preparing while a job runs)
	it("carries breakPrep \"preparing\" during a taken break while a job is running", async () => {
		const chat = stores.chatStore.createChat("Taken job running");
		const now = Date.now();
		stores.chatStore.saveMessages(chat.id, [...offerMessages("call_job", now), newBreakTakenMessage("call_job", 10, now - 1000)]);
		stores.jobStore.createJob({ kind: "research", chatId: chat.id, toolCallId: "job_call_1" });

		const body = await getJobs(chat.id);
		assert.equal(body.breakPrep, "preparing");
	});

	// plan 028 part 1: compactionRunning alone makes breakPrep "preparing" (a reply is already written)
	it("carries breakPrep \"preparing\" during a taken break while a compaction is running", async () => {
		const chat = stores.chatStore.createChat("Taken compaction running");
		const now = Date.now();
		const big = (id: string) => ({ ...newUserMessage(`${id}: ${"x".repeat(100 * 1024)}`), id, timestamp: now - 5000 });
		stores.chatStore.saveMessages(chat.id, [
			big("m1"),
			big("m2"),
			big("m3"),
			...offerMessages("call_compact", now).slice(1),
			newBreakTakenMessage("call_compact", 10, now - 1000),
			{ id: "a_ret", role: "assistant", content: [{ type: "text", text: "Ready." }], stopReason: "stop", timestamp: now - 500 } as never,
		]);
		let release!: () => void;
		let entered!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const started = new Promise<void>((resolve) => {
			entered = resolve;
		});
		const run = ensureCompacted(
			{
				chatStore: stores.chatStore,
				engine: { model: { provider: "faux", id: "test", contextWindow: 1_000_000 } } as never,
				modelId: "faux:test",
				kind: "teach",
				thresholdTokens: 40_000,
				systemPromptTokens: 100,
				summarize: async () => {
					entered();
					await gate;
					return {
						summary: "SUMMARY",
						usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
					};
				},
			},
			chat.id,
		);
		try {
			await started;
			assert.equal(compactionInFlight(chat.id), true);
			const body = await getJobs(chat.id);
			assert.equal(body.breakPrep, "preparing");
		} finally {
			release();
			await run;
		}
	});

	// plan 028 part 1: wakePending alone makes breakPrep "preparing" (a reply is already written)
	it("carries breakPrep \"preparing\" during a taken break while a wake turn is about to start", async () => {
		const chat = stores.chatStore.createChat("Taken wake pending");
		const now = Date.now();
		stores.chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "test-model" } });
		stores.chatStore.saveMessages(chat.id, [
			...offerMessages("call_wake", now),
			newBreakTakenMessage("call_wake", 10, now - 1000),
			{ id: "a_ret", role: "assistant", content: [{ type: "text", text: "Ready." }], stopReason: "stop", timestamp: now - 500 } as never,
		]);
		const job = stores.jobStore.createJob({ kind: "research", chatId: chat.id, toolCallId: "wake_job" });
		const done = stores.jobStore.updateJob(job.id, {
			status: "done",
			result: { brief: "done", sources: [] },
			delivery: { kind: "result", status: "pending" },
		})!;
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		setTurnRunner(async () => {
			await gate;
			return 200;
		});
		void deliverJobResult(buildSubagentSteer(done, { brief: "done", sources: [] }));
		try {
			assert.equal(listJobs(chat.id).some((j) => j.status === "running"), false);
			assert.equal(isTurnRunning(chat.id), false);
			const body = await getJobs(chat.id);
			assert.equal(body.breakPrep, "preparing");
		} finally {
			release();
			discardChatDeliveries(chat.id);
		}
	});

	// plan 028 part 1: jobs GET carries breakPrep "ready" once reply is written and nothing runs
	it("carries breakPrep \"ready\" during a taken break when reply is written and nothing is running", async () => {
		const chat = stores.chatStore.createChat("Taken ready");
		const now = Date.now();
		stores.chatStore.saveMessages(chat.id, [
			...offerMessages("call_ready", now),
			newBreakTakenMessage("call_ready", 10, now - 1000),
			{
				id: "a_ret",
				role: "assistant",
				content: [{ type: "text", text: "Ready." }],
				stopReason: "stop",
				timestamp: now - 500,
			} as never,
		]);

		const body = await getJobs(chat.id);
		assert.equal(body.breakPrep, "ready");
	});

	// plan 028 part 1: jobs GET carries breakPrep "failed" when nothing runs and no reply was written
	it("carries breakPrep \"failed\" during a taken break when nothing runs and no reply was written", async () => {
		const chat = stores.chatStore.createChat("Taken failed");
		const now = Date.now();
		stores.chatStore.saveMessages(chat.id, [...offerMessages("call_failed", now), newBreakTakenMessage("call_failed", 10, now - 1000)]);

		const body = await getJobs(chat.id);
		assert.equal(body.breakPrep, "failed");
	});

	// plan 028 part 1: omitted with no break
	it("omits breakPrep when there is no break", async () => {
		const chat = stores.chatStore.createChat("No break");
		stores.chatStore.saveMessages(chat.id, [{ ...newUserMessage("hi"), id: "u1", timestamp: Date.now() }]);

		const body = await getJobs(chat.id);
		assert.equal("breakPrep" in body, false);
	});

	// plan 028 part 1: omitted with a skipped break
	it("omits breakPrep when the latest break was skipped", async () => {
		const chat = stores.chatStore.createChat("Skipped break");
		const now = Date.now();
		stores.chatStore.saveMessages(chat.id, [...offerMessages("call_skip", now), newBreakSkippedMessage("call_skip", now - 1000)]);

		const body = await getJobs(chat.id);
		assert.equal("breakPrep" in body, false);
	});

	// plan 028 part 1: omitted with an ended break
	it("omits breakPrep when the latest break has ended", async () => {
		const chat = stores.chatStore.createChat("Ended break");
		const now = Date.now();
		stores.chatStore.saveMessages(chat.id, [
			...offerMessages("call_end", now),
			newBreakTakenMessage("call_end", 10, now - 2000),
			newBreakEndedMessage("call_end", 1000, "", now - 1000),
		]);

		const body = await getJobs(chat.id);
		assert.equal("breakPrep" in body, false);
	});
});
