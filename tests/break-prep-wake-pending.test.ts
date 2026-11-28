import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import type { SteerMessage } from "../src/core/contracts.ts";

let tmpDir: string;
let deliverJobResult: typeof import("../src/server/jobs.ts").deliverJobResult;
let discardChatDeliveries: typeof import("../src/server/jobs.ts").discardChatDeliveries;
let setTurnRunner: typeof import("../src/server/jobs.ts").setTurnRunner;
let wakePending: typeof import("../src/server/jobs.ts").wakePending;
let stores: typeof import("../src/server/index.ts").stores;
let buildSubagentSteer: typeof import("../src/core/contracts.ts").buildSubagentSteer;

before(async () => {
	tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-break-wake-pending-"));
	process.env.LH_DATA_DIR = tmpDir;
	process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";
	({ deliverJobResult, discardChatDeliveries, setTurnRunner, wakePending } = await import("../src/server/jobs.ts"));
	({ stores } = await import("../src/server/index.ts"));
	({ buildSubagentSteer } = await import("../src/core/contracts.ts"));
});

after(() => {
	fs.rmSync(tmpDir, { recursive: true, force: true });
});

function createPendingJobSteer(chatId: string, toolCallId: string): SteerMessage {
	const job = stores.jobStore.createJob({ kind: "research", chatId, toolCallId });
	const done = stores.jobStore.updateJob(job.id, {
		status: "done",
		result: { brief: "done", sources: [] },
		delivery: { kind: "result", status: "pending" },
	})!;
	return buildSubagentSteer(done, { brief: "done", sources: [] });
}

describe("wakePending", () => {
	// plan 028 part 1: empty -> false
	it("returns false when the steer queue is empty", () => {
		const chat = stores.chatStore.createChat("Wake empty");
		assert.equal(wakePending(chat.id), false);
	});

	// plan 028 part 1: queued deliverable steer -> true
	it("returns true when a deliverable steer is queued", async () => {
		const chat = stores.chatStore.createChat("Wake queued");
		stores.chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "test-model" } });
		const steer = createPendingJobSteer(chat.id, "call_queued");

		let releaseRunner!: () => void;
		const gate = new Promise<void>((resolve) => {
			releaseRunner = resolve;
		});
		setTurnRunner(async () => {
			await gate;
			return 200;
		});

		try {
			void deliverJobResult(steer);
			assert.equal(wakePending(chat.id), true);
		} finally {
			releaseRunner();
			discardChatDeliveries(chat.id);
		}
	});

	// plan 028 part 1: waking -> true
	it("returns true while a queued steer is waking", async () => {
		const chat = stores.chatStore.createChat("Wake waking");
		stores.chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "test-model" } });
		const steer = createPendingJobSteer(chat.id, "call_waking");

		let enteredRunner!: () => void;
		const runnerEntered = new Promise<void>((resolve) => {
			enteredRunner = resolve;
		});
		let releaseRunner!: () => void;
		const gate = new Promise<void>((resolve) => {
			releaseRunner = resolve;
		});
		setTurnRunner(async () => {
			enteredRunner();
			await gate;
			return 200;
		});

		const delivery = deliverJobResult(steer);
		try {
			await runnerEntered;
			assert.equal(wakePending(chat.id), true);
		} finally {
			releaseRunner();
			discardChatDeliveries(chat.id);
			await delivery;
		}
	});

	// plan 028 part 1: deferred -> false
	it("returns false when the queued steer is deferred", async () => {
		const chat = stores.chatStore.createChat("Wake deferred");
		stores.chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "test-model" } });
		const steer = createPendingJobSteer(chat.id, "call_deferred");

		let ran!: () => void;
		const runnerDone = new Promise<void>((resolve) => {
			ran = resolve;
		});
		setTurnRunner(async () => {
			ran();
			return 500;
		});

		void deliverJobResult(steer);
		try {
			await runnerDone;
			await new Promise((r) => setTimeout(r, 20));
			assert.equal(wakePending(chat.id), false);
		} finally {
			discardChatDeliveries(chat.id);
		}
	});

	// plan 028 part 1: a non-deferred, non-waking entry counts only when automaticFollowUpAllowed would deliver it now
	it("returns false when automatic follow-up is not allowed (subscription without background consent)", async () => {
		const chat = stores.chatStore.createChat("Wake no consent");
		stores.chatStore.saveSettings(chat.id, { model: { provider: "chatgpt", id: "gpt-test" } });
		const steer = createPendingJobSteer(chat.id, "call_noconsent");
		setTurnRunner(async () => 200);

		void deliverJobResult(steer);
		try {
			assert.equal(wakePending(chat.id), false);
		} finally {
			discardChatDeliveries(chat.id);
		}
	});

	// plan 028 part 1: held by an open question -> false
	it("returns false when a queued steer is held back by an open question", async () => {
		const chat = stores.chatStore.createChat("Wake open question");
		stores.chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "test-model" } });
		stores.chatStore.saveMessages(chat.id, [
			{ id: "u1", role: "user", content: "hello", timestamp: 1 } as never,
			{
				id: "a1",
				role: "assistant",
				content: [{ type: "toolCall", id: "quiz-call", name: "quiz", arguments: { question: "q", choices: ["a", "b"] } as never }],
				api: "openai-completions",
				provider: "openrouter",
				model: "test",
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				stopReason: "toolUse",
				timestamp: 2,
			} as never,
		]);
		const steer = createPendingJobSteer(chat.id, "call_question");
		setTurnRunner(async () => 200);

		void deliverJobResult(steer);
		try {
			assert.equal(wakePending(chat.id), false);
		} finally {
			discardChatDeliveries(chat.id);
		}
	});
});

describe("wakePending (dismissal)", () => {
	it("returns false when a queued steer is held back by a dismissal tail", () => {
		const chat = stores.chatStore.createChat("Wake dismissal");
		stores.chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "test-model" } });
		stores.chatStore.saveMessages(chat.id, [
			{ id: "u1", role: "user", content: "hello", timestamp: 1 } as never,
			{
				id: "a1",
				role: "assistant",
				content: [{ type: "toolCall", id: "quiz-dismissed", name: "quiz", arguments: { question: "q", choices: ["a", "b"] } as never }],
				api: "openai-completions",
				provider: "openrouter",
				model: "test",
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				stopReason: "toolUse",
				timestamp: 2,
			} as never,
			{
				id: "r1",
				role: "toolResult",
				toolCallId: "quiz-dismissed",
				toolName: "quiz",
				content: [{ type: "text", text: "{\"dismissed\":true}" }],
				details: { dismissed: true },
				isError: false,
				timestamp: 3,
			} as never,
		]);
		const job = stores.jobStore.createJob({ kind: "research", chatId: chat.id, toolCallId: "call_dismissed" });
		const done = stores.jobStore.updateJob(job.id, {
			status: "done",
			result: { brief: "done", sources: [] },
			delivery: { kind: "result", status: "pending" },
		})!;
		const steer = buildSubagentSteer(done, { brief: "done", sources: [] });
		setTurnRunner(async () => 200);

		void deliverJobResult(steer);
		try {
			assert.equal(wakePending(chat.id), false);
		} finally {
			discardChatDeliveries(chat.id);
		}
	});
});
