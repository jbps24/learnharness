import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import { createFauxCore, createProvider, fauxAssistantMessage, type Api, type SimpleStreamOptions, type StreamFunction } from "@earendil-works/pi-ai";
import { breakState, breakTimings, learningClock } from "../src/core/breaks.ts";
import { ChatInputError, inputAppends } from "../src/core/input-events.ts";
import { newBreakNoteMessage, newBreakTakenMessage, newUserMessage, type LhMarkerMessage, type LhMessage } from "../src/core/native-messages.ts";

const MIN = 60_000;
const TIMINGS = breakTimings({ intervalMinutes: 45, lengthMinutes: 10, resetMinutes: 10 });
const RETURN_NOTE_TEXT =
	"[Session note] The learner has just started a break. Write what they will read when they come back: re-orient them in one line (where we are, what's next), then continue teaching. Don't mention the break or its length.";

let tmpDir: string;
let POST: typeof import("../app/api/chats/[id]/break/route.ts").POST;
let stores: typeof import("../src/server/index.ts").stores;
let isTurnRunning: typeof import("../src/server/turn-liveness.ts").isTurnRunning;

before(async () => {
	tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-break-return-"));
	process.env.LH_DATA_DIR = tmpDir;
	({ POST } = await import("../app/api/chats/[id]/break/route.ts"));
	({ stores } = await import("../src/server/index.ts"));
	({ isTurnRunning } = await import("../src/server/turn-liveness.ts"));
});

after(() => {
	fs.rmSync(tmpDir, { recursive: true, force: true });
});

function pendingOfferMessages(callId: string, now = Date.now()): LhMessage[] {
	return [
		{ ...newUserMessage("hi"), id: "u1", timestamp: now - 5 * MIN },
		{
			id: `a_${callId}`,
			role: "assistant",
			content: [{ type: "toolCall", id: callId, name: "suggest_break", arguments: { requestedBy: "window" } }],
			stopReason: "toolUse",
			timestamp: now - 1000,
		} as never,
		{
			id: `r_${callId}`,
			role: "toolResult",
			toolCallId: callId,
			toolName: "suggest_break",
			content: [{ type: "text", text: "ok" }],
			details: { ok: true },
			isError: false,
			timestamp: now - 500,
		} as never,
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

describe("break-take inputAppends", () => {
	// plan 027 part 1: inputAppends for break-take appends break-taken (length from settings) and break-note (kind "return") with the verbatim return note
	it("appends break-taken and return break-note for a pending offer", () => {
		const now = 1_000_000;
		const msgs = pendingOfferMessages("call_take", now);
		const appends = inputAppends(
			{ messages: msgs },
			{ type: "break-take", toolCallId: "call_take" },
			now,
			{ enabled: true, intervalMinutes: 45, lengthMinutes: 15, resetMinutes: 10 },
		);
		assert.equal(appends.length, 2);

		const taken = appends[0] as LhMarkerMessage;
		assert.equal(taken.role, "custom");
		assert.equal(taken.customType, "break-taken");
		assert.deepEqual(taken.details, { toolCallId: "call_take", lengthMinutes: 15 });

		const note = appends[1] as LhMarkerMessage;
		assert.equal(note.role, "custom");
		assert.equal(note.customType, "break-note");
		assert.equal(note.display, false);
		assert.equal(note.content, RETURN_NOTE_TEXT);
		assert.equal((note.details as { kind?: unknown } | null)?.kind, "return");
	});

	// plan 027 part 1: inputAppends for break-take enforces the same guards as take (pending offer with that toolCallId)
	it("throws ChatInputError when no pending offer matches toolCallId", () => {
		const now = 1_000_000;
		assert.throws(
			() => inputAppends({ messages: [{ ...newUserMessage("hi"), id: "u1", timestamp: now }] }, { type: "break-take", toolCallId: "call_missing" }, now),
			ChatInputError,
		);
		assert.throws(
			() => inputAppends({ messages: pendingOfferMessages("call_real", now) }, { type: "break-take", toolCallId: "call_wrong" }, now),
			ChatInputError,
		);
	});
});

describe("break return turn via break route", () => {
	// plan 027 part 1: Take on an open break offer runs break-take through handleChatInput, appending break-taken + return note and running a teacher turn
	it("appends break-taken + return note and composes a teacher turn on Take", async () => {
		const { piModels } = await import("../src/agent/models.ts");
		const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
		const baseModel = faux.getModel();
		const providerId = "faux-break-return";
		const modelId = "faux-teacher-model";
		let calls = 0;
		const streamFn: StreamFunction<Api, SimpleStreamOptions> = (_model, context, options) => {
			calls++;
			return faux.streamSimple(baseModel, context, options);
		};
		faux.setResponses([fauxAssistantMessage("Here is where we pick up next.")]);
		piModels().setProvider(
			createProvider({
				id: providerId,
				name: "Faux Break Return",
				auth: { apiKey: { name: "Faux key", resolve: async () => ({ auth: {}, source: "test" }) } },
				models: [{ ...baseModel, id: modelId, provider: providerId }],
				api: { stream: streamFn, streamSimple: streamFn },
			}),
		);
		stores.settingsStore.writeSettings({ version: 1, breaks: { lengthMinutes: 10 } });
		const chat = stores.chatStore.createChat("Return turn");
		stores.chatStore.saveSettings(chat.id, { model: { provider: providerId, id: modelId } });
		stores.chatStore.saveMessages(chat.id, pendingOfferMessages("call_rt"));

		try {
			const res = await postBreak(chat.id, { input: { type: "take", toolCallId: "call_rt" } });
			assert.equal(res.status, 200);
			assert.deepEqual(await res.json(), { ok: true });

			const deadline = Date.now() + 2000;
			while ((calls === 0 || isTurnRunning(chat.id)) && Date.now() < deadline) {
				await new Promise((r) => setTimeout(r, 10));
			}
			assert.equal(calls, 1);

			const saved = stores.chatStore.getChat(chat.id)!;
			const taken = saved.messages.filter((m): m is LhMarkerMessage => m.role === "custom" && m.customType === "break-taken");
			assert.equal(taken.length, 1);
			const notes = saved.messages.filter(
				(m): m is LhMarkerMessage =>
					m.role === "custom" && m.customType === "break-note" && (m.details as { kind?: unknown } | null)?.kind === "return",
			);
			assert.equal(notes.length, 1);
			assert.equal(notes[0]!.content, RETURN_NOTE_TEXT);
			const replies = saved.messages.filter((m) => m.role === "assistant" && m.id !== "a_call_rt");
			assert.equal(replies.length, 1);
		} finally {
			piModels().deleteProvider(providerId);
		}
	});

	// plan 027 part 1: Take is refused (400) without a pending offer
	it("refuses Take with 400 when no break offer is pending", async () => {
		const chat = stores.chatStore.createChat("No offer take");
		stores.chatStore.saveMessages(chat.id, [{ ...newUserMessage("hi"), id: "u1", timestamp: Date.now() }]);
		const res = await postBreak(chat.id, { input: { type: "take", toolCallId: "call_none" } });
		assert.equal(res.status, 400);
	});
});

describe("breakState and learningClock during and after return turn", () => {
	// plan 027 part 1: the return turn does not count as learner activity; breakState/learningClock keep the break taken and the learner away while it runs
	it("keeps the break taken and the learner away while the return turn runs", () => {
		const takeAt = 20 * MIN;
		const msgs: LhMessage[] = [
			...pendingOfferMessages("call_away", takeAt),
			newBreakTakenMessage("call_away", 10, takeAt),
			newBreakNoteMessage("return", RETURN_NOTE_TEXT, undefined, takeAt),
		];
		const now = 35 * MIN;
		const clock = learningClock(msgs, undefined, TIMINGS, now, { turnRunning: true });
		assert.equal(clock.learningMs, 0);
		assert.equal(clock.awayMs, 15 * MIN);
		const state = breakState(msgs, undefined, TIMINGS, true, now);
		assert.equal(state.latest?.outcome, "taken");
	});

	// plan 027 part 1: breakState/learningClock keep the break taken and the learner away after the return turn finishes
	it("keeps the break taken and the learner away after the return turn writes a reply", () => {
		const takeAt = 20 * MIN;
		const msgs: LhMessage[] = [
			...pendingOfferMessages("call_after", takeAt),
			newBreakTakenMessage("call_after", 10, takeAt),
			newBreakNoteMessage("return", RETURN_NOTE_TEXT, undefined, takeAt),
			{
				id: "a_return",
				role: "assistant",
				content: [{ type: "text", text: "Welcome back!" }],
				stopReason: "stop",
				timestamp: 26 * MIN,
				durationMs: 2 * MIN,
			} as unknown as LhMessage,
		];
		const now = 35 * MIN;
		const clock = learningClock(msgs, undefined, TIMINGS, now);
		assert.equal(clock.learningMs, 0);
		assert.equal(clock.awayMs, 15 * MIN);
		const state = breakState(msgs, undefined, TIMINGS, true, now);
		assert.equal(state.latest?.outcome, "taken");
	});
});

describe("parseChatInput break-take validation", () => {
	it("rejects break-take input with empty toolCallId", async () => {
		const { parseChatInput } = await import("../src/core/input-events.ts");
		assert.throws(() => parseChatInput({ type: "break-take", toolCallId: "" }), ChatInputError);
	});
});
