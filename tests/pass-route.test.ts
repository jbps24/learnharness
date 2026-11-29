import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import { createFauxCore, createProvider, fauxAssistantMessage, type Api, type SimpleStreamOptions, type StreamFunction } from "@earendil-works/pi-ai";
import { subscribe } from "../src/core/events.ts";
import { newUserMessage, type LhMarkerMessage, type LhMessage } from "../src/core/native-messages.ts";

let tmpDir: string;
let POST: typeof import("../app/api/chats/[id]/pass/route.ts").POST;
let stores: typeof import("../src/server/index.ts").stores;
let beginTurn: typeof import("../src/server/turn-liveness.ts").beginTurn;
let endTurn: typeof import("../src/server/turn-liveness.ts").endTurn;
let isTurnRunning: typeof import("../src/server/turn-liveness.ts").isTurnRunning;

before(async () => {
	tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-pass-route-"));
	process.env.LH_DATA_DIR = tmpDir;
	({ POST } = await import("../app/api/chats/[id]/pass/route.ts"));
	({ stores } = await import("../src/server/index.ts"));
	({ beginTurn, endTurn, isTurnRunning } = await import("../src/server/turn-liveness.ts"));
});

after(() => {
	fs.rmSync(tmpDir, { recursive: true, force: true });
});

function postPass(chatId: string, body: unknown): Promise<Response> {
	return POST(
		new Request(`http://test/api/chats/${chatId}/pass`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		}),
		{ params: Promise.resolve({ id: chatId }) },
	);
}

function teachPhaseMessages(now = Date.now()): LhMessage[] {
	return [
		{ ...newUserMessage("hi"), id: "u1", timestamp: now - 5000 },
		{
			id: "a_pd",
			role: "assistant",
			content: [{ type: "toolCall", id: "call_pd", name: "probe_done", arguments: {} }],
			stopReason: "toolUse",
			timestamp: now - 4000,
		} as unknown as LhMessage,
		{
			id: "r_pd",
			role: "toolResult",
			toolCallId: "call_pd",
			toolName: "probe_done",
			content: [{ type: "text", text: "ok" }],
			details: { ok: true },
			isError: false,
			timestamp: now - 3999,
		} as unknown as LhMessage,
		{
			id: "a_q1",
			role: "assistant",
			content: [{ type: "toolCall", id: "call_q1", name: "quiz", arguments: { nodeId: "n1", stem: "Q1" } }],
			stopReason: "toolUse",
			timestamp: now - 3000,
		} as unknown as LhMessage,
		{
			id: "r_q1",
			role: "toolResult",
			toolCallId: "call_q1",
			toolName: "quiz",
			content: [{ type: "text", text: "ok" }],
			details: { kind: "quiz", questionText: "Q1", dontKnow: false, answers: [], answeredAt: "2026-11-27T00:00:00.000Z" },
			isError: false,
			timestamp: now - 2999,
		} as unknown as LhMessage,
	];
}

function detailOfferMessages(callId: string, now = Date.now()): LhMessage[] {
	return [
		...teachPhaseMessages(now),
		{
			id: `a_${callId}`,
			role: "assistant",
			content: [{ type: "toolCall", id: callId, name: "start_detail_pass", arguments: {} }],
			stopReason: "toolUse",
			timestamp: now - 1000,
		} as unknown as LhMessage,
		{
			id: `r_${callId}`,
			role: "toolResult",
			toolCallId: callId,
			toolName: "start_detail_pass",
			content: [{ type: "text", text: "ok" }],
			details: { ok: true },
			isError: false,
			timestamp: now - 500,
		} as unknown as LhMessage,
	];
}

describe("POST /api/chats/[id]/pass", () => {
	// plan 024 part 4: 404 for an unknown chat
	it("returns 404 for an unknown chat", async () => {
		const res = await postPass("chat_does_not_exist", { input: { type: "start-overview" } });
		assert.equal(res.status, 404);
	});

	// plan 024 part 4: 400 for an invalid input payload
	it("returns 400 for an invalid input payload", async () => {
		const chat = stores.chatStore.createChat("Bad body");
		const res = await postPass(chat.id, { input: { type: "bogus" } });
		assert.equal(res.status, 400);

		const missingId = await postPass(chat.id, { input: { type: "start-detail" } });
		assert.equal(missingId.status, 400);

		const stayMissingId = await postPass(chat.id, { input: { type: "stay" } });
		assert.equal(stayMissingId.status, 400);
	});

	// plan 024 part 4: 409 while a turn runs
	it("returns 409 while a turn is running", async () => {
		const chat = stores.chatStore.createChat("Running turn");
		stores.chatStore.saveMessages(chat.id, detailOfferMessages("call_run"));
		assert.equal(beginTurn(chat.id), true);
		try {
			const res = await postPass(chat.id, { input: { type: "stay", toolCallId: "call_run" } });
			assert.equal(res.status, 409);
		} finally {
			endTurn(chat.id);
		}
	});

	// plan 024 part 4: stay returns 400 when no offer is open
	it("returns 400 on stay when no offer is open", async () => {
		const chat = stores.chatStore.createChat("No offer");
		stores.chatStore.saveMessages(chat.id, teachPhaseMessages());
		const res = await postPass(chat.id, { input: { type: "stay", toolCallId: "call_none" } });
		assert.equal(res.status, 400);
	});

	// plan 024 part 4: stay returns 400 when toolCallId does not match the open offer
	it("returns 400 on stay when toolCallId does not match", async () => {
		const chat = stores.chatStore.createChat("Wrong id");
		stores.chatStore.saveMessages(chat.id, detailOfferMessages("call_real"));
		const res = await postPass(chat.id, { input: { type: "stay", toolCallId: "call_wrong" } });
		assert.equal(res.status, 400);
	});

	// plan 024 part 4: stay is a silent pass-stayed append
	it("appends pass-stayed silently and emits record-changed on stay", async () => {
		const chat = stores.chatStore.createChat("Stay ok");
		stores.chatStore.saveMessages(chat.id, detailOfferMessages("call_stay"));

		const events: string[] = [];
		const off = subscribe((e) => {
			if (e.type === "record-changed") events.push(e.chatId);
		});
		try {
			const res = await postPass(chat.id, { input: { type: "stay", toolCallId: "call_stay" } });
			assert.equal(res.status, 200);
			assert.deepEqual(await res.json(), { ok: true });
			assert.deepEqual(events, [chat.id]);

			const saved = stores.chatStore.getChat(chat.id)!;
			const stayed = saved.messages.filter((m): m is LhMarkerMessage => m.role === "custom" && m.customType === "pass-stayed");
			assert.equal(stayed.length, 1);
			assert.deepEqual(stayed[0]!.details, { toolCallId: "call_stay" });

			// Second stay on the same offer returns 400
			const second = await postPass(chat.id, { input: { type: "stay", toolCallId: "call_stay" } });
			assert.equal(second.status, 400);
		} finally {
			off();
		}
	});

	// plan 024 part 4: start-overview returns 400 on bad state (e.g. probe phase)
	it("returns 400 on start-overview in probe phase", async () => {
		const chat = stores.chatStore.createChat("Probe phase");
		stores.chatStore.saveMessages(chat.id, [{ ...newUserMessage("hi"), id: "u1", timestamp: Date.now() }]);
		const res = await postPass(chat.id, { input: { type: "start-overview" } });
		assert.equal(res.status, 400);
	});

	// plan 024 part 4: start-overview sets teachingStyle, runs handleChatInput, drains the stream;
	// start-detail runs handleChatInput and drains the stream
	it("handles start-overview and start-detail turns and drains the stream", async () => {
		const { piModels } = await import("../src/agent/models.ts");
		const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
		const baseModel = faux.getModel();
		const providerId = "faux-pass-route";
		const modelId = "faux-pass-model";
		let calls = 0;
		const streamFn: StreamFunction<Api, SimpleStreamOptions> = (_model, context, options) => {
			calls++;
			return faux.streamSimple(baseModel, context, options);
		};
		faux.setResponses([
			fauxAssistantMessage("Overview pass started."),
			fauxAssistantMessage("Detail pass started."),
		]);
		piModels().setProvider(
			createProvider({
				id: providerId,
				name: "Faux Pass Route",
				auth: { apiKey: { name: "Faux key", resolve: async () => ({ auth: {}, source: "test" }) } },
				models: [{ ...baseModel, id: modelId, provider: providerId }],
				api: { stream: streamFn, streamSimple: streamFn },
			}),
		);

		try {
			// start-overview
			const overviewChat = stores.chatStore.createChat("Start overview");
			stores.chatStore.saveSettings(overviewChat.id, { model: { provider: providerId, id: modelId } });
			stores.chatStore.saveMessages(overviewChat.id, teachPhaseMessages());

			const ovRes = await postPass(overviewChat.id, { input: { type: "start-overview" } });
			assert.equal(ovRes.status, 200);
			assert.deepEqual(await ovRes.json(), { ok: true });

			const ovDeadline = Date.now() + 2000;
			while ((calls < 1 || isTurnRunning(overviewChat.id)) && Date.now() < ovDeadline) {
				await new Promise((r) => setTimeout(r, 10));
			}
			assert.equal(calls, 1);

			const savedOv = stores.chatStore.getChat(overviewChat.id)!;
			assert.equal(savedOv.teachingStyle, "overview-first");
			const ovStarts = savedOv.messages.filter((m): m is LhMarkerMessage => m.role === "custom" && m.customType === "pass-start");
			assert.equal(ovStarts.length, 1);
			assert.deepEqual(ovStarts[0]!.details, { pass: "overview" });

			// start-detail with bad state -> 400
			const detailChat = stores.chatStore.createChat("Start detail");
			stores.chatStore.saveSettings(detailChat.id, { model: { provider: providerId, id: modelId } });
			stores.chatStore.saveMessages(detailChat.id, detailOfferMessages("call_det"));

			const badDet = await postPass(detailChat.id, { input: { type: "start-detail", toolCallId: "call_wrong" } });
			assert.equal(badDet.status, 400);

			// start-detail ok
			const detRes = await postPass(detailChat.id, { input: { type: "start-detail", toolCallId: "call_det" } });
			assert.equal(detRes.status, 200);
			assert.deepEqual(await detRes.json(), { ok: true });

			const detDeadline = Date.now() + 2000;
			while ((calls < 2 || isTurnRunning(detailChat.id)) && Date.now() < detDeadline) {
				await new Promise((r) => setTimeout(r, 10));
			}
			assert.equal(calls, 2);

			const savedDet = stores.chatStore.getChat(detailChat.id)!;
			const detStarts = savedDet.messages.filter((m): m is LhMarkerMessage => m.role === "custom" && m.customType === "pass-start");
			assert.equal(detStarts.length, 1);
			assert.deepEqual(detStarts[0]!.details, { pass: "detail" });
		} finally {
			piModels().deleteProvider(providerId);
		}
	});

	// plan 024 part 4: a failed handleChatInput response is forwarded, not reported as ok
	it("forwards the error when handleChatInput fails", async () => {
		const chat = stores.chatStore.createChat("Vanishing chat");
		stores.chatStore.saveMessages(chat.id, teachPhaseMessages());
		const realGet = stores.chatStore.getChat;
		const realSet = stores.chatStore.setTeachingStyle;
		let gone = false;
		stores.chatStore.getChat = (id: string) => (gone ? null : realGet(id));
		stores.chatStore.setTeachingStyle = (id, style) => {
			realSet(id, style);
			gone = true;
		};
		try {
			const res = await postPass(chat.id, { input: { type: "start-overview" } });
			assert.equal(res.status, 404);
		} finally {
			stores.chatStore.getChat = realGet;
			stores.chatStore.setTeachingStyle = realSet;
		}
	});
});
