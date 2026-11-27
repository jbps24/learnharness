import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import { newBreakTakenMessage, newUserMessage, type LhMessage } from "../src/core/native-messages.ts";

const MIN = 60_000;

let tmpDir: string;
let origRuntime: string | undefined;
let stores: typeof import("../src/server/index.ts").stores;
let register: typeof import("../instrumentation.ts").register;
let addedSigterm: NodeJS.SignalsListener[] = [];
let addedSigint: NodeJS.SignalsListener[] = [];

before(async () => {
	tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-break-shutdown-reg-"));
	process.env.LH_DATA_DIR = tmpDir;
	origRuntime = process.env.NEXT_RUNTIME;
	({ stores } = await import("../src/server/index.ts"));
	({ register } = await import("../instrumentation.ts"));
});

after(() => {
	for (const fn of addedSigterm) process.removeListener("SIGTERM", fn);
	for (const fn of addedSigint) process.removeListener("SIGINT", fn);
	if (origRuntime === undefined) delete process.env.NEXT_RUNTIME;
	else process.env.NEXT_RUNTIME = origRuntime;
	fs.rmSync(tmpDir, { recursive: true, force: true });
});

function takenBreakMessages(callId: string, takenAt: number): LhMessage[] {
	return [
		{ ...newUserMessage("hi"), id: `u_${callId}`, timestamp: takenAt - 5 * MIN },
		{
			id: `a_${callId}`,
			role: "assistant",
			content: [{ type: "toolCall", id: callId, name: "suggest_break", arguments: { requestedBy: "window" } }],
			stopReason: "toolUse",
			timestamp: takenAt - 1000,
		} as never,
		{
			id: `r_${callId}`,
			role: "toolResult",
			toolCallId: callId,
			toolName: "suggest_break",
			content: [{ type: "text", text: "ok" }],
			details: { ok: true },
			isError: false,
			timestamp: takenAt - 500,
		} as never,
		newBreakTakenMessage(callId, 10, takenAt),
	];
}

function endedBreakMs(chatId: string): number[] {
	const saved = stores.chatStore.getChat(chatId)!;
	return saved.messages
		.filter((m) => m.role === "custom" && m.customType === "break-ended")
		.map((m) => (m as unknown as { details: { breakMs: number } }).details.breakMs);
}

describe("instrumentation register break shutdown", () => {
	// plan 027 part 2: register only hooks break shutdown in the nodejs runtime
	it("does nothing when NEXT_RUNTIME is not nodejs", async () => {
		const beforeTerm = new Set(process.listeners("SIGTERM"));
		const beforeInt = new Set(process.listeners("SIGINT"));
		const chat = stores.chatStore.createChat("Edge runtime");
		try {
			stores.chatStore.saveMessages(chat.id, takenBreakMessages("call_edge", Date.now() - 2 * MIN));
			process.env.NEXT_RUNTIME = "edge";

			await register();

			assert.equal(process.listeners("SIGTERM").filter((fn) => !beforeTerm.has(fn)).length, 0);
			assert.equal(process.listeners("SIGINT").filter((fn) => !beforeInt.has(fn)).length, 0);
			const saved = stores.chatStore.getChat(chat.id)!;
			assert.equal(saved.messages.filter((m) => m.role === "custom" && m.customType === "break-ended").length, 0);
		} finally {
			stores.chatStore.deleteChat(chat.id);
		}
	});

	// plan 027 part 2: at startup in nodejs runtime, register runs endRunningBreaks once and attaches SIGTERM/SIGINT handlers
	it("ends running breaks at startup and registers SIGTERM and SIGINT handlers", async () => {
		const beforeTerm = new Set(process.listeners("SIGTERM"));
		const beforeInt = new Set(process.listeners("SIGINT"));
		const chat = stores.chatStore.createChat("Startup sweep");
		try {
			stores.chatStore.saveMessages(chat.id, takenBreakMessages("call_boot", Date.now() - 3 * MIN));
			process.env.NEXT_RUNTIME = "nodejs";

			await register();

			addedSigterm = process.listeners("SIGTERM").filter((fn) => !beforeTerm.has(fn));
			addedSigint = process.listeners("SIGINT").filter((fn) => !beforeInt.has(fn));
			assert.ok(addedSigterm.length >= 1, "expected register() to attach a SIGTERM listener");
			assert.ok(addedSigint.length >= 1, "expected register() to attach a SIGINT listener");

			const saved = stores.chatStore.getChat(chat.id)!;
			const ended = saved.messages.filter((m) => m.role === "custom" && m.customType === "break-ended");
			assert.equal(ended.length, 1);
			const ms = endedBreakMs(chat.id)[0]!;
			assert.ok(ms >= 3 * MIN && ms < 3 * MIN + 60_000, `breakMs ${ms} should be about 3 min (startup time)`);
		} finally {
			stores.chatStore.deleteChat(chat.id);
		}
	});

	// plan 027 part 2: on SIGTERM in nodejs runtime, run endRunningBreaks(Date.now()) then let the process exit as before
	it("ends running breaks and exits on SIGTERM", () => {
		assert.ok(addedSigterm.length >= 1, "expected a SIGTERM listener from register()");
		const chat = stores.chatStore.createChat("SIGTERM chat");
		const origExit = process.exit;
		const origKill = process.kill;
		let exited = false;
		try {
			stores.chatStore.saveMessages(chat.id, takenBreakMessages("call_term", Date.now() - 2 * MIN));
			process.exit = (() => {
				exited = true;
			}) as never;
			process.kill = (() => {
				exited = true;
				return true;
			}) as never;

			for (const fn of addedSigterm) fn("SIGTERM");

			const ms = endedBreakMs(chat.id);
			assert.equal(ms.length, 1);
			assert.ok(ms[0]! >= 2 * MIN && ms[0]! < 2 * MIN + 60_000, `breakMs ${ms[0]} should be about 2 min`);
			assert.equal(exited, true);
		} finally {
			process.exit = origExit;
			process.kill = origKill;
			stores.chatStore.deleteChat(chat.id);
		}
	});

	// plan 027 part 2: on SIGINT in nodejs runtime, run endRunningBreaks(Date.now()) then let the process exit as before
	it("ends running breaks and exits on SIGINT", () => {
		assert.ok(addedSigint.length >= 1, "expected a SIGINT listener from register()");
		const chat = stores.chatStore.createChat("SIGINT chat");
		const origExit = process.exit;
		const origKill = process.kill;
		let exited = false;
		try {
			stores.chatStore.saveMessages(chat.id, takenBreakMessages("call_int", Date.now() - 2 * MIN));
			process.exit = (() => {
				exited = true;
			}) as never;
			process.kill = (() => {
				exited = true;
				return true;
			}) as never;

			for (const fn of addedSigint) fn("SIGINT");

			const ms = endedBreakMs(chat.id);
			assert.equal(ms.length, 1);
			assert.ok(ms[0]! >= 2 * MIN && ms[0]! < 2 * MIN + 60_000, `breakMs ${ms[0]} should be about 2 min`);
			assert.equal(exited, true);
		} finally {
			process.exit = origExit;
			process.kill = origKill;
			stores.chatStore.deleteChat(chat.id);
		}
	});
});
