import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import { subscribe } from "../src/core/events.ts";
import { newUserMessage, type LhMessage } from "../src/core/native-messages.ts";

let tmpDir: string;
let POST: typeof import("../app/api/chats/[id]/clock-reset/route.ts").POST;
let stores: typeof import("../src/server/index.ts").stores;
let beginTurn: typeof import("../src/server/turn-liveness.ts").beginTurn;
let endTurn: typeof import("../src/server/turn-liveness.ts").endTurn;

before(async () => {
	tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-clock-reset-route-"));
	process.env.LH_DATA_DIR = tmpDir;
	({ POST } = await import("../app/api/chats/[id]/clock-reset/route.ts"));
	({ stores } = await import("../src/server/index.ts"));
	({ beginTurn, endTurn } = await import("../src/server/turn-liveness.ts"));
});

after(() => {
	fs.rmSync(tmpDir, { recursive: true, force: true });
});

function postClockReset(chatId: string): Promise<Response> {
	return POST(
		new Request(`http://test/api/chats/${chatId}/clock-reset`, {
			method: "POST",
		}),
		{ params: Promise.resolve({ id: chatId }) },
	);
}

function seedMessages(now = Date.now()): LhMessage[] {
	return [{ ...newUserMessage("Hello"), id: "u1", timestamp: now - 60_000 }];
}

describe("POST /api/chats/[id]/clock-reset", () => {
	// plan 045 part 1: unknown chat -> 404 { error: "Unknown chat" }
	it("returns 404 for an unknown chat", async () => {
		const res = await postClockReset("chat_does_not_exist");
		assert.equal(res.status, 404);
		assert.deepEqual(await res.json(), { error: "Unknown chat" });
	});

	// plan 045 part 1: practice chat -> 400 { error: "Practice chats have no learning clock." }
	it("returns 400 for a practice chat", async () => {
		const chat = stores.chatStore.createChat("Practice session", "practice");
		const res = await postClockReset(chat.id);
		assert.equal(res.status, 400);
		assert.deepEqual(await res.json(), { error: "Practice chats have no learning clock." });
	});

	// plan 045 part 1: teaching chat -> 200 { ok: true }, appends clock-reset, emits record-changed
	it("appends a clock-reset marker and emits record-changed for a teaching chat", async () => {
		const chat = stores.chatStore.createChat("Teach session");
		stores.chatStore.saveMessages(chat.id, seedMessages());

		const events: string[] = [];
		const unsub = subscribe((event) => {
			if (event.type === "record-changed") events.push(event.chatId);
		});
		try {
			const res = await postClockReset(chat.id);
			assert.equal(res.status, 200);
			assert.deepEqual(await res.json(), { ok: true });
		} finally {
			unsub();
		}

		const saved = stores.chatStore.getChat(chat.id);
		assert.ok(saved);
		const last = saved.messages.at(-1);
		assert.equal(last?.role, "custom");
		if (last?.role === "custom") {
			assert.equal(last.customType, "clock-reset");
		}
		assert.equal(saved.messages.filter((m) => m.role === "custom" && m.customType === "clock-reset").length, 1);
		assert.equal(saved.messages.length, 2);
		assert.equal(saved.messages[0]?.id, "u1");
		assert.deepEqual(events, [chat.id]);
	});

	// plan 045 part 1: reset is allowed while a turn runs
	it("allows clock-reset while a turn is running", async () => {
		const chat = stores.chatStore.createChat("Running turn");
		stores.chatStore.saveMessages(chat.id, seedMessages());
		assert.equal(beginTurn(chat.id), true);
		try {
			const res = await postClockReset(chat.id);
			assert.equal(res.status, 200);
			assert.deepEqual(await res.json(), { ok: true });
			const saved = stores.chatStore.getChat(chat.id);
			const last = saved?.messages.at(-1);
			assert.equal(last?.role, "custom");
			if (last?.role === "custom") {
				assert.equal(last.customType, "clock-reset");
			}
		} finally {
			endTurn(chat.id);
		}
	});
});
