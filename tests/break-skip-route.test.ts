import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import { createFauxCore, createProvider, fauxAssistantMessage, type Api, type SimpleStreamOptions, type StreamFunction } from "@earendil-works/pi-ai";
import type { PlanTree } from "../src/core/contracts/plan.ts";
import { newUserMessage, type LhMarkerMessage, type LhMessage } from "../src/core/native-messages.ts";

const MIN = 60_000;

let tmpDir: string;
let POST: typeof import("../app/api/chats/[id]/break/route.ts").POST;
let stores: typeof import("../src/server/index.ts").stores;
let beginTurn: typeof import("../src/server/turn-liveness.ts").beginTurn;
let endTurn: typeof import("../src/server/turn-liveness.ts").endTurn;

before(async () => {
	tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-break-skip-route-"));
	process.env.LH_DATA_DIR = tmpDir;
	({ POST } = await import("../app/api/chats/[id]/break/route.ts"));
	({ stores } = await import("../src/server/index.ts"));
	({ beginTurn, endTurn } = await import("../src/server/turn-liveness.ts"));
});

after(() => {
	fs.rmSync(tmpDir, { recursive: true, force: true });
});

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

function plainOfferMessages(callId: string, now = Date.now()): LhMessage[] {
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

function oneMoreOfferMessages(callId: string, now = Date.now()): LhMessage[] {
	return [
		{ ...newUserMessage("hi"), id: "u1", timestamp: now - 5 * MIN },
		{
			id: `a_${callId}`,
			role: "assistant",
			content: [{ type: "toolCall", id: callId, name: "suggest_break", arguments: { requestedBy: "window", oneMoreQuestion: true } }],
			stopReason: "toolUse",
			timestamp: now - 1000,
		} as never,
		{
			id: `r_${callId}`,
			role: "toolResult",
			toolCallId: callId,
			toolName: "suggest_break",
			content: [{ type: "text", text: "ok" }],
			details: { ok: true, requestedBy: "window", oneMoreQuestion: true },
			isError: false,
			timestamp: now - 500,
		} as never,
	];
}

describe("POST /api/chats/[id]/break (break-skip)", () => {
	// plan 036 part 1: plain Skip while a turn runs -> 409 "A turn is running." and nothing appended
	it("returns 409 and appends nothing on plain Skip while a turn is running", async () => {
		const chat = stores.chatStore.createChat("Plain skip running");
		const initial = plainOfferMessages("call_run_skip");
		stores.chatStore.saveMessages(chat.id, initial);
		assert.equal(beginTurn(chat.id), true);
		try {
			const res = await postBreak(chat.id, { input: { type: "skip", toolCallId: "call_run_skip" } });
			assert.equal(res.status, 409);
			assert.deepEqual(await res.json(), { error: "A turn is running." });

			const saved = stores.chatStore.getChat(chat.id)!;
			assert.equal(saved.messages.length, initial.length);
		} finally {
			endTurn(chat.id);
		}
	});

	// plan 036 part 1: Skip after Take -> 400 "No break offer is open."
	it("returns 400 on plain Skip after Take", async () => {
		const { piModels } = await import("../src/agent/models.ts");
		const { isTurnRunning } = await import("../src/server/turn-liveness.ts");
		const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
		const baseModel = faux.getModel();
		const providerId = "faux-break-skip-after-take";
		const modelId = "faux-teacher-model";
		const streamFn: StreamFunction<Api, SimpleStreamOptions> = (_model, context, options) =>
			faux.streamSimple(baseModel, context, options);
		faux.setResponses([fauxAssistantMessage("Ready when you are.")]);
		piModels().setProvider(
			createProvider({
				id: providerId,
				name: "Faux Break Skip After Take",
				auth: { apiKey: { name: "Faux key", resolve: async () => ({ auth: {}, source: "test" }) } },
				models: [{ ...baseModel, id: modelId, provider: providerId }],
				api: { stream: streamFn, streamSimple: streamFn },
			}),
		);
		const chat = stores.chatStore.createChat("Skip after Take");
		stores.chatStore.saveSettings(chat.id, { model: { provider: providerId, id: modelId } });
		stores.chatStore.saveMessages(chat.id, plainOfferMessages("call_take_first"));
		try {
			const takeRes = await postBreak(chat.id, { input: { type: "take", toolCallId: "call_take_first" } });
			assert.equal(takeRes.status, 200);
			const deadline = Date.now() + 2000;
			while (isTurnRunning(chat.id) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));

			const skipRes = await postBreak(chat.id, { input: { type: "skip", toolCallId: "call_take_first" } });
			assert.equal(skipRes.status, 400);
			assert.deepEqual(await skipRes.json(), { error: "No break offer is open." });
		} finally {
			piModels().deleteProvider(providerId);
		}
	});

	// plan 036 part 1: plain Skip does not call prepareUnitCutDuringBreak
	it("does not call prepareUnitCutDuringBreak on plain Skip", async () => {
		const { piModels } = await import("../src/agent/models.ts");
		const { isTurnRunning } = await import("../src/server/turn-liveness.ts");
		const { preparedJudgments } = await import("../src/server/unit-cut.ts");
		const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
		const baseModel = faux.getModel();
		const providerId = "faux-break-skip-unit-cut";
		const modelId = "faux-teacher-model";
		let calls = 0;
		const streamFn: StreamFunction<Api, SimpleStreamOptions> = (_model, context, options) => {
			calls++;
			return faux.streamSimple(baseModel, context, options);
		};
		faux.setResponses([fauxAssistantMessage("Continuing lesson.")]);
		piModels().setProvider(
			createProvider({
				id: providerId,
				name: "Faux Break Skip Unit Cut",
				auth: { apiKey: { name: "Faux key", resolve: async () => ({ auth: {}, source: "test" }) } },
				models: [{ ...baseModel, id: modelId, provider: providerId }],
				api: { stream: streamFn, streamSimple: streamFn },
			}),
		);
		preparedJudgments.clear();

		const tree: PlanTree = {
			nodes: [
				{ id: "n1", title: "Node 1" },
				{ id: "n2", title: "Node 2" },
			],
			edges: [{ from: "n1", to: "n2" }],
			units: [
				{ id: "u1", title: "Unit 1", nodeIds: ["n1"] },
				{ id: "u2", title: "Unit 2", nodeIds: ["n2"] },
			],
			version: 1,
		};
		const now = Date.now();
		const chat = stores.chatStore.createChat("Skip unit end");
		stores.chatStore.saveSettings(chat.id, { model: { provider: providerId, id: modelId } });
		stores.chatStore.saveTree(chat.id, tree);
		stores.chatStore.saveMessages(chat.id, [
			{
				id: "q_1",
				role: "assistant",
				content: [
					{ type: "text", text: "Checking n1" },
					{ type: "toolCall", id: "quiz_1", name: "quiz", arguments: { nodeId: "n1", question: "Q?" } },
				],
				timestamp: now - 7 * MIN,
			} as unknown as LhMessage,
			{
				id: "qr_1",
				role: "toolResult",
				toolCallId: "quiz_1",
				toolName: "quiz",
				content: [{ type: "text", text: "ok" }],
				details: { ok: true },
				isError: false,
				timestamp: now - 6 * MIN,
			} as never,
			...plainOfferMessages("call_skip_unit", now),
		]);

		try {
			const res = await postBreak(chat.id, { input: { type: "skip", toolCallId: "call_skip_unit" } });
			assert.equal(res.status, 200);
			const deadline = Date.now() + 2000;
			while ((calls === 0 || isTurnRunning(chat.id)) && Date.now() < deadline) {
				await new Promise((r) => setTimeout(r, 10));
			}
			assert.equal(calls, 1);
			assert.equal(preparedJudgments.has(chat.id), false);
		} finally {
			preparedJudgments.clear();
			piModels().deleteProvider(providerId);
		}
	});

	// plan 036 part 1: one-more-question Skip still appends break-skipped with oneMoreQuestion: true and the one-more-question note (not the keep-going note)
	it("appends break-skipped with oneMoreQuestion: true and one-more-question note on one-more-question Skip", async () => {
		const { piModels } = await import("../src/agent/models.ts");
		const { isTurnRunning } = await import("../src/server/turn-liveness.ts");
		const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
		const baseModel = faux.getModel();
		const providerId = "faux-break-skip-om-only";
		const modelId = "faux-teacher-model";
		let calls = 0;
		const streamFn: StreamFunction<Api, SimpleStreamOptions> = (_model, context, options) => {
			calls++;
			return faux.streamSimple(baseModel, context, options);
		};
		faux.setResponses([fauxAssistantMessage("Here is your final question.")]);
		piModels().setProvider(
			createProvider({
				id: providerId,
				name: "Faux Break Skip OM",
				auth: { apiKey: { name: "Faux key", resolve: async () => ({ auth: {}, source: "test" }) } },
				models: [{ ...baseModel, id: modelId, provider: providerId }],
				api: { stream: streamFn, streamSimple: streamFn },
			}),
		);
		const chat = stores.chatStore.createChat("One more skip");
		stores.chatStore.saveSettings(chat.id, { model: { provider: providerId, id: modelId } });
		stores.chatStore.saveMessages(chat.id, oneMoreOfferMessages("call_om_only"));
		try {
			const res = await postBreak(chat.id, { input: { type: "skip", toolCallId: "call_om_only" } });
			assert.equal(res.status, 200);
			assert.deepEqual(await res.json(), { ok: true });

			const deadline = Date.now() + 2000;
			while ((calls === 0 || isTurnRunning(chat.id)) && Date.now() < deadline) {
				await new Promise((r) => setTimeout(r, 10));
			}
			assert.equal(calls, 1);

			const saved = stores.chatStore.getChat(chat.id)!;
			const skipped = saved.messages.filter((m): m is LhMarkerMessage => m.role === "custom" && m.customType === "break-skipped");
			assert.equal(skipped.length, 1);
			assert.deepEqual(skipped[0]!.details, { toolCallId: "call_om_only", oneMoreQuestion: true });

			const omNotes = saved.messages.filter(
				(m): m is LhMarkerMessage =>
					m.role === "custom" && m.customType === "break-note" && (m.details as { kind?: unknown } | null)?.kind === "one-more-question",
			);
			const kgNotes = saved.messages.filter(
				(m): m is LhMarkerMessage =>
					m.role === "custom" && m.customType === "break-note" && (m.details as { kind?: unknown } | null)?.kind === "keep-going",
			);
			assert.equal(omNotes.length, 1);
			assert.equal(kgNotes.length, 0);
		} finally {
			piModels().deleteProvider(providerId);
		}
	});
});
