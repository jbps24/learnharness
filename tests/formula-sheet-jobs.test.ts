import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";

describe("formula-sheet jobs integration", () => {
	let dataDir = "";
	let abortJob: typeof import("../src/server/jobs.ts").abortJob;
	let recoverStaleJobs: typeof import("../src/server/jobs.ts").recoverStaleJobs;
	let setJobRespawn: typeof import("../src/server/jobs.ts").setJobRespawn;
	let stores: typeof import("../src/server/stores.ts").stores;
	let registerJobAbort: typeof import("../src/agent/subagents/aborts.ts").registerJobAbort;
	let unregisterJobAbort: typeof import("../src/agent/subagents/aborts.ts").unregisterJobAbort;

	before(async () => {
		dataDir = mkdtempSync(path.join(tmpdir(), "lh-formula-jobs-"));
		process.env.LH_DATA_DIR = dataDir;
		({ abortJob, recoverStaleJobs, setJobRespawn } = await import("../src/server/jobs.ts"));
		({ stores } = await import("../src/server/stores.ts"));
		({ registerJobAbort, unregisterJobAbort } = await import("../src/agent/subagents/aborts.ts"));
	});

	after(() => {
		if (dataDir) rmSync(dataDir, { recursive: true, force: true });
	});

	// plan 049 part 3: abortJob marks formula-sheet: job error without teacher message
	it("aborts a running formula-sheet: job with interrupted error and no teacher message", () => {
		const chat = stores.chatStore.createChat("Formula Abort Test");
		const job = stores.jobStore.createJob({
			kind: "pdf",
			chatId: chat.id,
			toolCallId: `formula-sheet:1:${chat.id}`,
			activity: "collecting formulas",
		});
		const controller = new AbortController();
		registerJobAbort(job.id, controller);

		try {
			const outcome = abortJob(job.id);
			assert.deepEqual(outcome, { ok: true });
			assert.equal(controller.signal.aborted, true);

			const updated = stores.jobStore.getJob(job.id);
			assert.equal(updated?.status, "error");
			assert.equal(updated?.error, "Formula collection was interrupted.");
			assert.equal(updated?.delivery, undefined);
			assert.deepEqual(stores.chatStore.getChat(chat.id)?.messages, []);
		} finally {
			unregisterJobAbort(job.id);
		}
	});

	// plan 049 part 3: recoverStaleJobs marks orphaned formula-sheet: job error without re-running or teacher message
	it("recovers orphaned formula-sheet: jobs as interrupted without re-running or sending a teacher message", () => {
		const chat = stores.chatStore.createChat("Formula Recovery Test");
		const job = stores.jobStore.createJob({
			kind: "pdf",
			chatId: chat.id,
			toolCallId: `formula-sheet:2:${chat.id}`,
			activity: "collecting formulas",
		});

		let respawned = 0;
		setJobRespawn(() => {
			respawned += 1;
		});

		const wakeState = (globalThis as { __lhWakePipeline?: { lastSweepAt: number } }).__lhWakePipeline;
		if (wakeState) wakeState.lastSweepAt = 0;
		recoverStaleJobs();

		assert.equal(respawned, 0);
		const updated = stores.jobStore.getJob(job.id);
		assert.equal(updated?.status, "error");
		assert.equal(updated?.error, "Formula collection was interrupted.");
		assert.equal(updated?.delivery, undefined);
		assert.deepEqual(stores.chatStore.getChat(chat.id)?.messages, []);
	});

	// plan 049 part 3: recoverStaleJobs skips live jobs
	it("skips live formula-sheet: jobs during stale-job recovery", () => {
		const chat = stores.chatStore.createChat("Formula Live Recovery Test");
		const job = stores.jobStore.createJob({
			kind: "pdf",
			chatId: chat.id,
			toolCallId: `formula-sheet:3:${chat.id}`,
			activity: "collecting formulas",
		});
		const controller = new AbortController();
		registerJobAbort(job.id, controller);

		try {
			const wakeState = (globalThis as { __lhWakePipeline?: { lastSweepAt: number } }).__lhWakePipeline;
			if (wakeState) wakeState.lastSweepAt = 0;
			recoverStaleJobs();

			const updated = stores.jobStore.getJob(job.id);
			assert.equal(updated?.status, "running");
			assert.equal(updated?.error, undefined);
		} finally {
			unregisterJobAbort(job.id);
		}
	});
});
