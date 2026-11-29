import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import { createFauxCore, createProvider, fauxAssistantMessage, type Api, type SimpleStreamOptions, type StreamFunction } from "@earendil-works/pi-ai";
import { subscribe } from "../src/core/events.ts";
import { newBreakEndedMessage, newBreakNoteMessage, newBreakTakenMessage, newUserMessage, toLlmMessages, type LhMarkerMessage, type LhMessage } from "../src/core/native-messages.ts";

const MIN = 60_000;
const RETURN_NOTE_TEXT =
	"[Session note] The learner has just started a break. Write what they will read when they come back: re-orient them in one line (where we are, what's next), then continue teaching. Don't mention the break or its length.";

let tmpDir: string;
let POST: typeof import("../app/api/chats/[id]/break/route.ts").POST;
let stores: typeof import("../src/server/index.ts").stores;
let beginTurn: typeof import("../src/server/turn-liveness.ts").beginTurn;
let endTurn: typeof import("../src/server/turn-liveness.ts").endTurn;
let isTurnRunning: typeof import("../src/server/turn-liveness.ts").isTurnRunning;

before(async () => {
	tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-break-continue-ready-"));
	process.env.LH_DATA_DIR = tmpDir;
	({ POST } = await import("../app/api/chats/[id]/break/route.ts"));
	({ stores } = await import("../src/server/index.ts"));
	({ beginTurn, endTurn, isTurnRunning } = await import("../src/server/turn-liveness.ts"));
});

after(() => {
	fs.rmSync(tmpDir, { recursive: true, force: true });
});

function takenBreakMessages(callId: string, takenAt: number, extra: LhMessage[] = []): LhMessage[] {
	return [
		{ ...newUserMessage("hi"), id: "u1", timestamp: takenAt - 5 * MIN },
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
		newBreakNoteMessage("return", RETURN_NOTE_TEXT, undefined, takenAt),
		...extra,
	];
}

function postBreak(chatId: string, body: unknown): Promise<Response> {
	return POST(
		new Request(`http://test/api/chats/${chatId}/break`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		}),
		{ params: Promise.resolve({ id: chatId }) },
	);
}

describe("POST /api/chats/[id]/break type: continue", () => {
	// plan 027 part 1: Continue when a teacher reply was written after break-taken appends break-ended with real breakMs and empty content, emits record-changed, and starts no turn
	it("appends silent break-ended with empty content and starts no turn when a teacher reply exists after break-taken", async () => {
		const takenAt = Date.now() - 2 * MIN;
		const chat = stores.chatStore.createChat("Reply ready");
		stores.chatStore.saveMessages(
			chat.id,
			takenBreakMessages("call_ready", takenAt, [
				{
					id: "a_return_ready",
					role: "assistant",
					content: [{ type: "text", text: "Let's continue with integration." }],
					stopReason: "stop",
					timestamp: takenAt + 3000,
				} as unknown as LhMessage,
			]),
		);

		const events: string[] = [];
		const off = subscribe((e) => {
			if (e.type === "record-changed") events.push(e.chatId);
		});
		try {
			const res = await postBreak(chat.id, { input: { type: "continue", toolCallId: "call_ready" } });
			assert.equal(res.status, 200);
			assert.deepEqual(await res.json(), { ok: true });
			assert.deepEqual(events, [chat.id]);
			assert.equal(isTurnRunning(chat.id), false);

			const saved = stores.chatStore.getChat(chat.id)!;
			const ended = saved.messages.filter((m): m is LhMarkerMessage => m.role === "custom" && m.customType === "break-ended");
			assert.equal(ended.length, 1);
			assert.equal(ended[0]!.content, "");
			const details = ended[0]!.details as { toolCallId?: unknown; breakMs?: number };
			assert.equal(details.toolCallId, "call_ready");
			assert.ok(typeof details.breakMs === "number" && details.breakMs >= 2 * MIN - 1000);
		} finally {
			off();
		}
	});

	// plan 027 part 1: Continue while the return turn is running is allowed (no 409) and appends break-ended with real breakMs and empty content
	it("allows Continue while the return turn is running (no 409) and appends silent break-ended", async () => {
		const takenAt = Date.now() - 90_000;
		const chat = stores.chatStore.createChat("Running return turn");
		stores.chatStore.saveMessages(chat.id, takenBreakMessages("call_running", takenAt));
		assert.equal(beginTurn(chat.id), true);

		const events: string[] = [];
		const off = subscribe((e) => {
			if (e.type === "record-changed") events.push(e.chatId);
		});
		try {
			const res = await postBreak(chat.id, { input: { type: "continue", toolCallId: "call_running" } });
			assert.equal(res.status, 200);
			assert.deepEqual(await res.json(), { ok: true });
			assert.deepEqual(events, [chat.id]);

			const saved = stores.chatStore.getChat(chat.id)!;
			const ended = saved.messages.filter((m): m is LhMarkerMessage => m.role === "custom" && m.customType === "break-ended");
			assert.equal(ended.length, 1);
			assert.equal(ended[0]!.content, "");
			const details = ended[0]!.details as { toolCallId?: unknown; breakMs?: number };
			assert.equal(details.toolCallId, "call_running");
			assert.ok(typeof details.breakMs === "number" && details.breakMs >= 89_000);
		} finally {
			off();
			endTurn(chat.id);
		}
	});

	// plan 027 part 1: Continue when no teacher reply was written after break-taken (failed or aborted) runs break-continue with today's note and starts a teacher turn
	it("runs break-continue with today's note when no teacher reply was written after break-taken", async () => {
		const { piModels } = await import("../src/agent/models.ts");
		const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
		const baseModel = faux.getModel();
		const providerId = "faux-break-continue-fallback";
		const modelId = "faux-teacher-model";
		let calls = 0;
		const streamFn: StreamFunction<Api, SimpleStreamOptions> = (_model, context, options) => {
			calls++;
			return faux.streamSimple(baseModel, context, options);
		};
		faux.setResponses([fauxAssistantMessage("Welcome back from the break.")]);
		piModels().setProvider(
			createProvider({
				id: providerId,
				name: "Faux Break Continue",
				auth: { apiKey: { name: "Faux key", resolve: async () => ({ auth: {}, source: "test" }) } },
				models: [{ ...baseModel, id: modelId, provider: providerId }],
				api: { stream: streamFn, streamSimple: streamFn },
			}),
		);

		const takenAt = Date.now() - 65_000;
		const chat = stores.chatStore.createChat("No reply fallback");
		stores.chatStore.saveSettings(chat.id, { model: { provider: providerId, id: modelId } });
		stores.chatStore.saveMessages(
			chat.id,
			takenBreakMessages("call_fallback", takenAt, [
				{
					id: "a_failed",
					role: "assistant",
					content: [],
					stopReason: "error",
					errorMessage: "boom",
					timestamp: takenAt + 2000,
				} as unknown as LhMessage,
			]),
		);

		try {
			const res = await postBreak(chat.id, { input: { type: "continue", toolCallId: "call_fallback" } });
			assert.equal(res.status, 200);
			assert.deepEqual(await res.json(), { ok: true });

			const deadline = Date.now() + 2000;
			while ((calls === 0 || isTurnRunning(chat.id)) && Date.now() < deadline) {
				await new Promise((r) => setTimeout(r, 10));
			}
			assert.equal(calls, 1);

			const saved = stores.chatStore.getChat(chat.id)!;
			const ended = saved.messages.filter((m): m is LhMarkerMessage => m.role === "custom" && m.customType === "break-ended");
			assert.equal(ended.length, 1);
			assert.match(ended[0]!.content, /\[Session note\] The learner is back from a \d+:\d{2} break\./);
		} finally {
			piModels().deleteProvider(providerId);
		}
	});

	// plan 027 part 1: Continue requires a taken break with matching toolCallId
	it("returns 400 when no break is taken or toolCallId does not match", async () => {
		const chat = stores.chatStore.createChat("No taken break");
		stores.chatStore.saveMessages(chat.id, [{ ...newUserMessage("hi"), id: "u1", timestamp: Date.now() }]);
		const res = await postBreak(chat.id, { input: { type: "continue", toolCallId: "call_missing" } });
		assert.equal(res.status, 400);
	});

	it("records elapsed breakMs rather than epoch timestamp on silent break-ended", async () => {
		const takenAt = Date.now() - 2 * MIN;
		const chat = stores.chatStore.createChat("Elapsed breakMs");
		stores.chatStore.saveMessages(
			chat.id,
			takenBreakMessages("call_elapsed", takenAt, [
				{
					id: "a_return_elapsed",
					role: "assistant",
					content: [{ type: "text", text: "Welcome back." }],
					stopReason: "stop",
					timestamp: takenAt + 3000,
				} as unknown as LhMessage,
			]),
		);

		const res = await postBreak(chat.id, { input: { type: "continue", toolCallId: "call_elapsed" } });
		assert.equal(res.status, 200);
		const saved = stores.chatStore.getChat(chat.id)!;
		const ended = saved.messages.filter((m): m is LhMarkerMessage => m.role === "custom" && m.customType === "break-ended");
		assert.equal(ended.length, 1);
		const details = ended[0]!.details as { breakMs?: number };
		assert.ok(typeof details.breakMs === "number");
		assert.ok(details.breakMs >= 2 * MIN - 1000 && details.breakMs < 3 * MIN);
	});
});

describe("toLlmMessages break-ended markers", () => {
	it("omits a silent break-ended marker and keeps one with a note", () => {
		const silent = newBreakEndedMessage("call_wire", 1000, "", 1);
		const noted = newBreakEndedMessage("call_wire", 1000, "[Session note] back", 2);
		assert.deepEqual(toLlmMessages([silent]), []);
		const wire = toLlmMessages([silent, noted]);
		assert.equal(wire.length, 1);
		assert.deepEqual((wire[0] as { content: unknown }).content, [{ type: "text", text: "[Session note] back" }]);
	});
});
