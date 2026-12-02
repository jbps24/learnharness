import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";

// Plan 038: the stale-job sweep must not re-read (parse) the whole chat
// record once per job just to learn that the chat exists.
describe("stale-job sweep: chat reads (plan 038)", () => {
	let dataDir = "";
	let recoverStaleJobs: typeof import("../src/server/jobs.ts").recoverStaleJobs;
	let setJobRespawn: typeof import("../src/server/jobs.ts").setJobRespawn;
	let stores: typeof import("../src/server/stores.ts").stores;

	before(async () => {
		dataDir = mkdtempSync(path.join(tmpdir(), "lh-sweep-chat-reads-"));
		process.env.LH_DATA_DIR = dataDir;
		({ recoverStaleJobs, setJobRespawn } = await import("../src/server/jobs.ts"));
		({ stores } = await import("../src/server/stores.ts"));
	});

	after(() => {
		setJobRespawn(() => {});
		if (dataDir) rmSync(dataDir, { recursive: true, force: true });
	});

	function resetSweepThrottle(): void {
		const g = globalThis as { __lhWakePipeline?: { lastSweepAt: number } };
		if (g.__lhWakePipeline) g.__lhWakePipeline.lastSweepAt = 0;
	}

	function chatWithMessage(title: string): string {
		const chat = stores.chatStore.createChat(title);
		stores.chatStore.saveMessages(chat.id, [{ id: "u1", role: "user", content: "hello", timestamp: 1 } as never]);
		return chat.id;
	}

	/** Run the sweep while recording every direct chatStore.getChat id. */
	function sweepRecordingReads(): string[] {
		const ids: string[] = [];
		const original = stores.chatStore.getChat;
		stores.chatStore.getChat = (id: string) => {
			ids.push(id);
			return original(id);
		};
		try {
			resetSweepThrottle();
			recoverStaleJobs();
		} finally {
			stores.chatStore.getChat = original;
		}
		return ids;
	}

	it("does not read the chat record once per finished job", () => {
		const chatId = chatWithMessage("Sweep reads");
		for (let i = 0; i < 20; i++) {
			const job = stores.jobStore.createJob({ kind: "research", chatId, toolCallId: `call-reads-${i}` });
			stores.jobStore.updateJob(job.id, { status: "done", activity: "finished" });
		}
		const reads = sweepRecordingReads().filter((id) => id === chatId);
		assert.equal(reads.length, 0, `the sweep read the chat ${reads.length} times`);
	});

	it("still re-spawns an orphan running job of an existing chat", () => {
		const chatId = chatWithMessage("Sweep orphan");
		const job = stores.jobStore.createJob({ kind: "research", chatId, toolCallId: "call-orphan" });
		const respawned: string[] = [];
		setJobRespawn((id) => {
			respawned.push(id);
		});
		resetSweepThrottle();
		recoverStaleJobs();
		assert.equal(respawned.filter((id) => id === job.id).length, 1);
		stores.jobStore.updateJob(job.id, { status: "done", activity: "settled (test)" });
	});

	it("does not visit the jobs of a deleted chat", () => {
		const chatId = chatWithMessage("Sweep deleted");
		const job = stores.jobStore.createJob({ kind: "research", chatId, toolCallId: "call-deleted" });
		assert.equal(stores.chatStore.deleteChat(chatId), true);
		const respawned: string[] = [];
		setJobRespawn((id) => {
			respawned.push(id);
		});
		resetSweepThrottle();
		recoverStaleJobs();
		assert.ok(!respawned.includes(job.id));
	});
});
