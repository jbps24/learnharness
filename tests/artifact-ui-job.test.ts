import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import type { JobRecord } from "../src/core/contracts/jobs.ts";
import type { JobStore } from "../src/core/ports.ts";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-artifact-ui-job-"));
process.env.LH_DATA_DIR = TMP_DATA;

type Post = (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;
let POST: Post;
let createChat: (title: string) => { id: string; title: string };
let getChat: (id: string) => { messages: unknown[] } | undefined;
let saveMessages: (id: string, messages: unknown[]) => void;
let jobStore: JobStore;

before(async () => {
	const route = await import("../app/api/chats/[id]/artifact-ui/route.ts");
	POST = route.POST;
	const server = await import("../src/server/chats.ts");
	createChat = server.createChat;
	getChat = server.getChat as typeof getChat;
	const { chatStore } = await import("../src/store/chats.ts");
	saveMessages = (id, messages) => chatStore.saveMessages(id, messages as never);
	const jobs = await import("../src/store/jobs.ts");
	jobStore = jobs.jobStore;
});

const post = (id: string, body: unknown) =>
	POST(new Request("http://x/api", { method: "POST", body: JSON.stringify(body) }), {
		params: Promise.resolve({ id }),
	});

const FIXED_UPDATED_AT = "2026-10-01T00:00:00.000Z";
const SAMPLE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>';

function createDoneVisualJob(chatId: string, toolCallId: string): JobRecord {
	const job = jobStore.createJob({ kind: "visual", chatId, toolCallId });
	return jobStore.updateJob(job.id, {
		status: "done",
		result: { svg: SAMPLE_SVG },
		updatedAt: FIXED_UPDATED_AT,
	})!;
}

describe("POST /api/chats/:id/artifact-ui (jobId path)", () => {
	// plan 056 part 1: 404 Unknown chat for an unknown chat on the jobId path
	it("404s an unknown chat", async () => {
		const res = await post("unknown-chat", { input: { jobId: "job-1", inverted: true } });
		assert.equal(res.status, 404);
		assert.deepEqual(await res.json(), { error: "Unknown chat" });
	});

	// plan 056 part 1: 400 when body has neither jobId nor messageId, has both, or inverted is not a boolean
	it("400s when body has neither, both, non-string id, or non-boolean inverted", async () => {
		const chat = createChat("Job UI body guards");
		const job = createDoneVisualJob(chat.id, "call-guard");

		assert.equal((await post(chat.id, {})).status, 400);
		assert.equal((await post(chat.id, { input: { inverted: true } })).status, 400);
		assert.equal((await post(chat.id, { input: { jobId: 123, inverted: true } })).status, 400);
		assert.equal(
			(await post(chat.id, { input: { jobId: job.id, messageId: "steer_x", inverted: true } })).status,
			400,
		);
		assert.equal((await post(chat.id, { input: { jobId: job.id, inverted: "true" } })).status, 400);
		assert.equal((await post(chat.id, { input: { jobId: job.id } })).status, 400);
		assert.equal(jobStore.getJob(job.id)?.ui, undefined);
	});

	// plan 056 part 1: 400 and nothing written for unknown jobId, other chat job, running visual job, or done demo job
	it("400s and writes nothing for unknown, other-chat, non-done, or non-visual jobs", async () => {
		const chat = createChat("Job UI target guards");
		const otherChat = createChat("Other chat");
		const otherJob = createDoneVisualJob(otherChat.id, "call-other");
		const runningVisual = jobStore.createJob({ kind: "visual", chatId: chat.id, toolCallId: "call-run" });
		const errorVisual = jobStore.updateJob(
			jobStore.createJob({ kind: "visual", chatId: chat.id, toolCallId: "call-err" }).id,
			{ status: "error", error: "failed", updatedAt: FIXED_UPDATED_AT },
		)!;
		const demoJob = jobStore.updateJob(
			jobStore.createJob({ kind: "demo", chatId: chat.id, toolCallId: "call-demo" }).id,
			{ status: "done", result: { title: "Demo", html: "<p>hi</p>", tested: true }, updatedAt: FIXED_UPDATED_AT },
		)!;

		assert.equal((await post(chat.id, { input: { jobId: "nonexistent-job", inverted: true } })).status, 400);
		assert.equal((await post(chat.id, { input: { jobId: otherJob.id, inverted: true } })).status, 400);
		assert.equal((await post(chat.id, { input: { jobId: runningVisual.id, inverted: true } })).status, 400);
		assert.equal((await post(chat.id, { input: { jobId: errorVisual.id, inverted: true } })).status, 400);
		assert.equal((await post(chat.id, { input: { jobId: demoJob.id, inverted: true } })).status, 400);

		assert.equal(jobStore.getJob(otherJob.id)?.ui, undefined);
		assert.equal(jobStore.getJob(runningVisual.id)?.ui, undefined);
		assert.equal(jobStore.getJob(errorVisual.id)?.ui, undefined);
		assert.equal(jobStore.getJob(demoJob.id)?.ui, undefined);
	});

	// plan 056 part 1: done visual job of this chat -> 200, ui.inverted saved, updatedAt unchanged, chat messages untouched
	it("persists ui.inverted onto a done visual job without changing updatedAt or chat messages", async () => {
		const chat = createChat("Job UI round trip");
		const initialMessages = [{ id: "m1", role: "user", content: "Draw a circle" }];
		saveMessages(chat.id, initialMessages);
		const job = createDoneVisualJob(chat.id, "call-ok");

		const res1 = await post(chat.id, { input: { jobId: job.id, inverted: true } });
		assert.equal(res1.status, 200);
		assert.deepEqual(await res1.json(), { ok: true });

		let savedJob = jobStore.getJob(job.id)!;
		assert.deepEqual(savedJob.ui, { inverted: true });
		assert.equal(savedJob.updatedAt, FIXED_UPDATED_AT);
		assert.deepEqual(getChat(chat.id)?.messages, initialMessages);

		const res2 = await post(chat.id, { input: { jobId: job.id, inverted: false } });
		assert.equal(res2.status, 200);
		assert.deepEqual(await res2.json(), { ok: true });

		savedJob = jobStore.getJob(job.id)!;
		assert.deepEqual(savedJob.ui, { inverted: false });
		assert.equal(savedJob.updatedAt, FIXED_UPDATED_AT);
		assert.deepEqual(getChat(chat.id)?.messages, initialMessages);
	});
});

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});
