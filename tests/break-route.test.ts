import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import { breakState, breakTimings } from "../src/core/breaks.ts";
import { subscribe } from "../src/core/events.ts";
import { newUserMessage, type LhMarkerMessage, type LhMessage } from "../src/core/native-messages.ts";
import { createFauxCore, createProvider, fauxAssistantMessage, type Api, type SimpleStreamOptions, type StreamFunction } from "@earendil-works/pi-ai";
import type { PlanTree } from "../src/core/contracts/plan.ts";

const MIN = 60_000;
const TIMINGS = breakTimings({ intervalMinutes: 45, lengthMinutes: 10, resetMinutes: 10 });

let tmpDir: string;
let POST: typeof import("../app/api/chats/[id]/break/route.ts").POST;
let stores: typeof import("../src/server/index.ts").stores;
let beginTurn: typeof import("../src/server/turn-liveness.ts").beginTurn;
let endTurn: typeof import("../src/server/turn-liveness.ts").endTurn;

before(async () => {
	tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-break-route-"));
	process.env.LH_DATA_DIR = tmpDir;
	({ POST } = await import("../app/api/chats/[id]/break/route.ts"));
	({ stores } = await import("../src/server/index.ts"));
	({ beginTurn, endTurn } = await import("../src/server/turn-liveness.ts"));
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

describe("POST /api/chats/[id]/break", () => {
	// plan 002 part 4: 404 for an unknown chat
	it("returns 404 for an unknown chat", async () => {
		const res = await postBreak("chat_does_not_exist", { input: { type: "take", toolCallId: "call_1" } });
		assert.equal(res.status, 404);
	});

	// plan 002 part 4: invalid input body returns 400
	it("returns 400 for an invalid input payload", async () => {
		const chat = stores.chatStore.createChat("Bad body");
		const res = await postBreak(chat.id, { input: { type: "bogus", toolCallId: "call_1" } });
		assert.equal(res.status, 400);
	});

	// plan 002 part 4: Take during a running turn -> 409 { error: "A turn is running." }
	it("returns 409 while a turn is running", async () => {
		const chat = stores.chatStore.createChat("Running turn");
		stores.chatStore.saveMessages(chat.id, pendingOfferMessages("call_run"));
		assert.equal(beginTurn(chat.id), true);
		try {
			const res = await postBreak(chat.id, { input: { type: "take", toolCallId: "call_run" } });
			assert.equal(res.status, 409);
			assert.deepEqual(await res.json(), { error: "A turn is running." });
		} finally {
			endTurn(chat.id);
		}
	});

	// plan 002 part 4: Take with the wrong id -> 400 { error: "No break offer is open." }
	it("returns 400 when toolCallId does not match the pending offer", async () => {
		const chat = stores.chatStore.createChat("Wrong id");
		stores.chatStore.saveMessages(chat.id, pendingOfferMessages("call_real"));

		const res = await postBreak(chat.id, { input: { type: "take", toolCallId: "call_wrong" } });
		assert.equal(res.status, 400);
		assert.deepEqual(await res.json(), { error: "No break offer is open." });
	});

	// plan 002 part 4: 400 { error: "No break offer is open." } when no offer exists
	it("returns 400 when no break offer is pending", async () => {
		const chat = stores.chatStore.createChat("No offer");
		stores.chatStore.saveMessages(chat.id, [{ ...newUserMessage("hi"), id: "u1", timestamp: Date.now() }]);

		const res = await postBreak(chat.id, { input: { type: "take", toolCallId: "call_none" } });
		assert.equal(res.status, 400);
		assert.deepEqual(await res.json(), { error: "No break offer is open." });
	});

	// plan 027 part 1: Take appends break-taken with effective lengthMinutes and starts the return turn
	it("appends break-taken with effective lengthMinutes and starts return turn", async () => {
		const { piModels } = await import("../src/agent/models.ts");
		const { isTurnRunning } = await import("../src/server/turn-liveness.ts");
		const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
		const baseModel = faux.getModel();
		const providerId = "faux-break-take-len";
		const modelId = "faux-teacher-model";
		const streamFn: StreamFunction<Api, SimpleStreamOptions> = (_model, context, options) =>
			faux.streamSimple(baseModel, context, options);
		faux.setResponses([fauxAssistantMessage("Ready when you are.")]);
		piModels().setProvider(
			createProvider({
				id: providerId,
				name: "Faux Break Take",
				auth: { apiKey: { name: "Faux key", resolve: async () => ({ auth: {}, source: "test" }) } },
				models: [{ ...baseModel, id: modelId, provider: providerId }],
				api: { stream: streamFn, streamSimple: streamFn },
			}),
		);
		stores.settingsStore.writeSettings({ version: 1, breaks: { lengthMinutes: 12 } });
		const chat = stores.chatStore.createChat("Take ok");
		stores.chatStore.saveSettings(chat.id, { model: { provider: providerId, id: modelId } });
		stores.chatStore.saveMessages(chat.id, pendingOfferMessages("call_take"));
		try {
			const res = await postBreak(chat.id, { input: { type: "take", toolCallId: "call_take" } });
			assert.equal(res.status, 200);
			assert.deepEqual(await res.json(), { ok: true });
			const deadline = Date.now() + 2000;
			while (isTurnRunning(chat.id) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));

			const saved = stores.chatStore.getChat(chat.id)!;
			const taken = saved.messages.filter((m): m is LhMarkerMessage => m.role === "custom" && m.customType === "break-taken");
			assert.equal(taken.length, 1);
			assert.deepEqual(taken[0]!.details, { toolCallId: "call_take", lengthMinutes: 12 });
		} finally {
			piModels().deleteProvider(providerId);
		}
	});

	// an open plugin question blocks Take/Skip: Continue would be refused, trapping the learner on the break screen
	it("returns 400 and appends nothing while a plugin question is open", async () => {
		const chat = stores.chatStore.createChat("Plugin question open");
		const now = Date.now();
		const questionMessage = {
			id: "a_pq",
			role: "assistant",
			content: [{ type: "toolCall", id: "call_pq", name: "plugin_question", arguments: {} }],
			lhQuestions: "unreadable",
			stopReason: "toolUse",
			timestamp: now - 2000,
		} as unknown as LhMessage;
		const messages = [questionMessage, ...pendingOfferMessages("call_pq_break", now)];
		stores.chatStore.saveMessages(chat.id, messages);

		const res = await postBreak(chat.id, { input: { type: "take", toolCallId: "call_pq_break" } });
		assert.equal(res.status, 400);
		assert.deepEqual(await res.json(), { error: "Answer or dismiss the pending plugin question first" });

		const saved = stores.chatStore.getChat(chat.id)!;
		assert.equal(saved.messages.filter((m) => m.role === "custom" && m.customType === "break-taken").length, 0);
	});

	// plan 002 part 4: Take then Skip -> 400 (no longer pending)
	it("returns 400 on Skip after Take", async () => {
		const { piModels } = await import("../src/agent/models.ts");
		const { isTurnRunning } = await import("../src/server/turn-liveness.ts");
		const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
		const baseModel = faux.getModel();
		const providerId = "faux-break-ts";
		const modelId = "faux-teacher-model";
		const streamFn: StreamFunction<Api, SimpleStreamOptions> = (_model, context, options) =>
			faux.streamSimple(baseModel, context, options);
		faux.setResponses([fauxAssistantMessage("Ready when you are.")]);
		piModels().setProvider(
			createProvider({
				id: providerId,
				name: "Faux Break TS",
				auth: { apiKey: { name: "Faux key", resolve: async () => ({ auth: {}, source: "test" }) } },
				models: [{ ...baseModel, id: modelId, provider: providerId }],
				api: { stream: streamFn, streamSimple: streamFn },
			}),
		);
		const chat = stores.chatStore.createChat("Take then Skip");
		stores.chatStore.saveSettings(chat.id, { model: { provider: providerId, id: modelId } });
		stores.chatStore.saveMessages(chat.id, pendingOfferMessages("call_ts"));
		try {
			const takeRes = await postBreak(chat.id, { input: { type: "take", toolCallId: "call_ts" } });
			assert.equal(takeRes.status, 200);
			const deadline = Date.now() + 2000;
			while (isTurnRunning(chat.id) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));

			const skipRes = await postBreak(chat.id, { input: { type: "skip", toolCallId: "call_ts" } });
			assert.equal(skipRes.status, 400);
			assert.deepEqual(await skipRes.json(), { error: "No break offer is open." });
		} finally {
			piModels().deleteProvider(providerId);
		}
	});

	// plan 002 part 4: Take twice -> the second gets 400 and the transcript holds one break-taken
	it("returns 400 on second Take and keeps a single break-taken marker", async () => {
		const { piModels } = await import("../src/agent/models.ts");
		const { isTurnRunning } = await import("../src/server/turn-liveness.ts");
		const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
		const baseModel = faux.getModel();
		const providerId = "faux-break-twice";
		const modelId = "faux-teacher-model";
		const streamFn: StreamFunction<Api, SimpleStreamOptions> = (_model, context, options) =>
			faux.streamSimple(baseModel, context, options);
		faux.setResponses([fauxAssistantMessage("Ready when you are.")]);
		piModels().setProvider(
			createProvider({
				id: providerId,
				name: "Faux Break Twice",
				auth: { apiKey: { name: "Faux key", resolve: async () => ({ auth: {}, source: "test" }) } },
				models: [{ ...baseModel, id: modelId, provider: providerId }],
				api: { stream: streamFn, streamSimple: streamFn },
			}),
		);
		const chat = stores.chatStore.createChat("Take twice");
		stores.chatStore.saveSettings(chat.id, { model: { provider: providerId, id: modelId } });
		stores.chatStore.saveMessages(chat.id, pendingOfferMessages("call_twice"));
		try {
			const first = await postBreak(chat.id, { input: { type: "take", toolCallId: "call_twice" } });
			assert.equal(first.status, 200);
			const deadline = Date.now() + 2000;
			while (isTurnRunning(chat.id) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));

			const second = await postBreak(chat.id, { input: { type: "take", toolCallId: "call_twice" } });
			assert.equal(second.status, 400);
			assert.deepEqual(await second.json(), { error: "No break offer is open." });

			const saved = stores.chatStore.getChat(chat.id)!;
			const taken = saved.messages.filter((m) => m.role === "custom" && m.customType === "break-taken");
			assert.equal(taken.length, 1);
		} finally {
			piModels().deleteProvider(providerId);
		}
	});

	// plan 036 part 1: Skip appends break-skipped, emits record-changed, returns { ok: true }, and appends keep-going break-note after it
	it("appends break-skipped and emits record-changed on Skip", async () => {
		const { piModels } = await import("../src/agent/models.ts");
		const { isTurnRunning } = await import("../src/server/turn-liveness.ts");
		const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
		const baseModel = faux.getModel();
		const providerId = "faux-break-skip-ok";
		const modelId = "faux-teacher-model";
		const streamFn: StreamFunction<Api, SimpleStreamOptions> = (_model, context, options) =>
			faux.streamSimple(baseModel, context, options);
		faux.setResponses([fauxAssistantMessage("Continuing the lesson.")]);
		piModels().setProvider(
			createProvider({
				id: providerId,
				name: "Faux Break Skip",
				auth: { apiKey: { name: "Faux key", resolve: async () => ({ auth: {}, source: "test" }) } },
				models: [{ ...baseModel, id: modelId, provider: providerId }],
				api: { stream: streamFn, streamSimple: streamFn },
			}),
		);
		const chat = stores.chatStore.createChat("Skip ok");
		stores.chatStore.saveSettings(chat.id, { model: { provider: providerId, id: modelId } });
		stores.chatStore.saveMessages(chat.id, pendingOfferMessages("call_skip"));

		const events: string[] = [];
		const off = subscribe((e) => {
			if (e.type === "record-changed") events.push(e.chatId);
		});
		try {
			const res = await postBreak(chat.id, { input: { type: "skip", toolCallId: "call_skip" } });
			assert.equal(res.status, 200);
			assert.deepEqual(await res.json(), { ok: true });
			assert.ok(events.includes(chat.id));

			const deadline = Date.now() + 2000;
			while (isTurnRunning(chat.id) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));

			const saved = stores.chatStore.getChat(chat.id)!;
			const state = breakState(saved.messages, saved.sideChats, TIMINGS, true, Date.now());
			assert.equal(state.latest?.outcome, "skipped");
			const skippedIdx = saved.messages.findIndex((m) => m.role === "custom" && m.customType === "break-skipped");
			const noteIdx = saved.messages.findIndex(
				(m) => m.role === "custom" && m.customType === "break-note" && (m.details as { kind?: unknown } | null)?.kind === "keep-going",
			);
			assert.ok(skippedIdx >= 0);
			assert.ok(noteIdx > skippedIdx);
			assert.equal(
				saved.messages.filter((m) => m.role === "custom" && m.customType === "break-skipped").length,
				1,
			);
			assert.equal(
				saved.messages.filter(
					(m) => m.role === "custom" && m.customType === "break-note" && (m.details as { kind?: unknown } | null)?.kind === "keep-going",
				).length,
				1,
			);
		} finally {
			off();
			piModels().deleteProvider(providerId);
		}
	});

	// plan 002 part 4: changing lengthMinutes in settings after Take leaves the marker's saved lengthMinutes
	it("preserves the saved lengthMinutes on break-taken after settings change", async () => {
		const { piModels } = await import("../src/agent/models.ts");
		const { isTurnRunning } = await import("../src/server/turn-liveness.ts");
		const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
		const baseModel = faux.getModel();
		const providerId = "faux-break-len-pres";
		const modelId = "faux-teacher-model";
		const streamFn: StreamFunction<Api, SimpleStreamOptions> = (_model, context, options) =>
			faux.streamSimple(baseModel, context, options);
		faux.setResponses([fauxAssistantMessage("Ready when you are.")]);
		piModels().setProvider(
			createProvider({
				id: providerId,
				name: "Faux Break Len",
				auth: { apiKey: { name: "Faux key", resolve: async () => ({ auth: {}, source: "test" }) } },
				models: [{ ...baseModel, id: modelId, provider: providerId }],
				api: { stream: streamFn, streamSimple: streamFn },
			}),
		);
		stores.settingsStore.writeSettings({ version: 1, breaks: { lengthMinutes: 8 } });
		const chat = stores.chatStore.createChat("Length preserved");
		stores.chatStore.saveSettings(chat.id, { model: { provider: providerId, id: modelId } });
		stores.chatStore.saveMessages(chat.id, pendingOfferMessages("call_len"));
		try {
			const res = await postBreak(chat.id, { input: { type: "take", toolCallId: "call_len" } });
			assert.equal(res.status, 200);
			const deadline = Date.now() + 2000;
			while (isTurnRunning(chat.id) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));

			stores.settingsStore.writeSettings({ version: 1, breaks: { lengthMinutes: 20 } });
			const saved = stores.chatStore.getChat(chat.id)!;
			const state = breakState(saved.messages, saved.sideChats, TIMINGS, true, Date.now());
			assert.equal(state.latest?.outcome, "taken");
			assert.equal(state.latest?.lengthMinutes, 8);
		} finally {
			piModels().deleteProvider(providerId);
		}
	});

	// plan 027 part 1: Take path no longer calls prepareUnitCutDuringBreak (the return turn's pre-turn gate handles due unit cuts); Skip does not either
	it("does not call prepareUnitCutDuringBreak on Take or Skip", async () => {
		const { piModels } = await import("../src/agent/models.ts");
		const { isTurnRunning } = await import("../src/server/turn-liveness.ts");
		const { preparedJudgments } = await import("../src/server/unit-cut.ts");
		const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
		const baseModel = faux.getModel();
		const providerId = "faux-break-route";
		const modelId = "faux-cut-model";
		let calls = 0;
		const streamFn: StreamFunction<Api, SimpleStreamOptions> = (_model, context, options) => {
			calls++;
			return faux.streamSimple(baseModel, context, options);
		};
		faux.setResponses([fauxAssistantMessage("Continuing after skip."), fauxAssistantMessage("Continuing lesson.")]);
		piModels().setProvider(
			createProvider({
				id: providerId,
				name: "Faux Break Route",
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
		const unitEndMessages = (callId: string): LhMessage[] => {
			const now = Date.now();
			return [
				{
					id: `q_${callId}`,
					role: "assistant",
					content: [
						{ type: "text", text: "Checking n1" },
						{ type: "toolCall", id: `quiz_${callId}`, name: "quiz", arguments: { nodeId: "n1", question: "Q?" } },
					],
					timestamp: now - 7 * MIN,
				} as unknown as LhMessage,
				{
					id: `qr_${callId}`,
					role: "toolResult",
					toolCallId: `quiz_${callId}`,
					toolName: "quiz",
					content: [{ type: "text", text: "ok" }],
					details: { ok: true },
					isError: false,
					timestamp: now - 6 * MIN,
				} as never,
				...pendingOfferMessages(callId, now),
			];
		};

		try {
			const skipChat = stores.chatStore.createChat("Skip unit end");
			stores.chatStore.saveSettings(skipChat.id, { model: { provider: providerId, id: modelId } });
			stores.chatStore.saveTree(skipChat.id, tree);
			stores.chatStore.saveMessages(skipChat.id, unitEndMessages("call_skip_prep"));

			const skipRes = await postBreak(skipChat.id, { input: { type: "skip", toolCallId: "call_skip_prep" } });
			assert.equal(skipRes.status, 200);
			const skipDeadline = Date.now() + 2000;
			while ((calls === 0 || isTurnRunning(skipChat.id)) && Date.now() < skipDeadline) {
				await new Promise((r) => setTimeout(r, 10));
			}
			assert.equal(calls, 1);
			assert.equal(preparedJudgments.has(skipChat.id), false);
			calls = 0;

			const takeChat = stores.chatStore.createChat("Take unit end");
			stores.chatStore.saveSettings(takeChat.id, { model: { provider: providerId, id: modelId } });
			stores.chatStore.saveTree(takeChat.id, tree);
			stores.chatStore.saveMessages(takeChat.id, unitEndMessages("call_take_prep"));

			const takeRes = await postBreak(takeChat.id, { input: { type: "take", toolCallId: "call_take_prep" } });
			assert.equal(takeRes.status, 200);

			const deadline = Date.now() + 2000;
			while ((calls === 0 || isTurnRunning(takeChat.id)) && Date.now() < deadline) {
				await new Promise((r) => setTimeout(r, 10));
			}
			assert.equal(calls, 1);
			assert.equal(preparedJudgments.has(takeChat.id), false);
		} finally {
			preparedJudgments.clear();
			piModels().deleteProvider(providerId);
		}
	});

	// plan 036 part 1: both plain skip and one-more-question skip start one teacher turn with their respective break-note
	it("starts one teacher turn with break-note on both plain skip and one-more-question skip", async () => {
		const { piModels } = await import("../src/agent/models.ts");
		const { isTurnRunning } = await import("../src/server/turn-liveness.ts");
		const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
		const baseModel = faux.getModel();
		const providerId = "faux-break-one-more-route";
		const modelId = "faux-teacher-model";
		let calls = 0;
		let lastContext: Parameters<StreamFunction<Api, SimpleStreamOptions>>[1] | undefined;
		const streamFn: StreamFunction<Api, SimpleStreamOptions> = (_model, context, options) => {
			calls++;
			lastContext = context;
			return faux.streamSimple(baseModel, context, options);
		};
		faux.setResponses([
			fauxAssistantMessage("Continuing from where we stopped."),
			fauxAssistantMessage("Here is the remaining question."),
		]);
		piModels().setProvider(
			createProvider({
				id: providerId,
				name: "Faux Break One More",
				auth: { apiKey: { name: "Faux key", resolve: async () => ({ auth: {}, source: "test" }) } },
				models: [{ ...baseModel, id: modelId, provider: providerId }],
				api: { stream: streamFn, streamSimple: streamFn },
			}),
		);

		const probeDoneMessages = (now: number): LhMessage[] => [
			{
				id: "a_probe_done",
				role: "assistant",
				content: [{ type: "toolCall", id: "call_pd", name: "probe_done", arguments: {} }],
				stopReason: "toolUse",
				timestamp: now - 4 * MIN,
			} as unknown as LhMessage,
			{
				id: "r_probe_done",
				role: "toolResult",
				toolCallId: "call_pd",
				toolName: "probe_done",
				content: [{ type: "text", text: "ok" }],
				details: { ok: true },
				isError: false,
				timestamp: now - 4 * MIN + 1,
			} as unknown as LhMessage,
		];

		const oneMoreOfferMessages = (callId: string, now = Date.now()): LhMessage[] => [
			{ ...newUserMessage("hi"), id: "u1", timestamp: now - 5 * MIN },
			...probeDoneMessages(now),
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

		const expectedKeepGoingNoteText =
			"[Session note] The learner chose to keep going instead of taking the break. Continue teaching from where you stopped. Don't mention the break.";

		const expectedNoteText =
			'[Session note] The learner wants to answer the one remaining question of this node before the break. Pose it now. After their answer, give one line of feedback and suggest the break (requestedBy "window").';

		try {
			// Plain skip appends marker + keep-going note and starts one teacher turn whose model context ends with the keep-going note
			const plainChat = stores.chatStore.createChat("Plain skip");
			stores.chatStore.saveSettings(plainChat.id, { model: { provider: providerId, id: modelId } });
			stores.chatStore.saveMessages(plainChat.id, [{ ...newUserMessage("hi"), id: "u0", timestamp: Date.now() - 5 * MIN }, ...probeDoneMessages(Date.now()), ...pendingOfferMessages("call_plain_skip").slice(1)]);

			const plainRes = await postBreak(plainChat.id, { input: { type: "skip", toolCallId: "call_plain_skip" } });
			assert.equal(plainRes.status, 200);
			assert.deepEqual(await plainRes.json(), { ok: true });

			const plainDeadline = Date.now() + 2000;
			while ((calls === 0 || isTurnRunning(plainChat.id)) && Date.now() < plainDeadline) {
				await new Promise((r) => setTimeout(r, 10));
			}
			assert.equal(calls, 1);
			const lastMsg = lastContext?.messages.at(-1);
			assert.equal(lastMsg?.role, "user");
			const lastText = typeof lastMsg?.content === "string"
				? lastMsg.content
				: lastMsg?.content.filter((b): b is { type: "text"; text: string } => b.type === "text").map((b) => b.text).join("");
			assert.equal(lastText, expectedKeepGoingNoteText);

			const plainSaved = stores.chatStore.getChat(plainChat.id)!;
			const plainSkipped = plainSaved.messages.filter((m): m is LhMarkerMessage => m.role === "custom" && m.customType === "break-skipped");
			assert.equal(plainSkipped.length, 1);
			assert.equal((plainSkipped[0]!.details as { oneMoreQuestion?: unknown }).oneMoreQuestion, undefined);
			const plainNotes = plainSaved.messages.filter(
				(m): m is LhMarkerMessage =>
					m.role === "custom" && m.customType === "break-note" && (m.details as { kind?: unknown } | null)?.kind === "keep-going",
			);
			assert.equal(plainNotes.length, 1);
			assert.equal(plainNotes[0]!.display, false);
			assert.equal(plainNotes[0]!.content, expectedKeepGoingNoteText);

			calls = 0;

			// One-more-question skip appends marker with flag and starts one teacher turn carrying the break-note
			const oneMoreChat = stores.chatStore.createChat("One more skip");
			stores.chatStore.saveSettings(oneMoreChat.id, { model: { provider: providerId, id: modelId } });
			stores.chatStore.saveMessages(oneMoreChat.id, oneMoreOfferMessages("call_one_more"));

			const res = await postBreak(oneMoreChat.id, { input: { type: "skip", toolCallId: "call_one_more" } });
			assert.equal(res.status, 200);
			assert.deepEqual(await res.json(), { ok: true });

			const deadline = Date.now() + 2000;
			while ((calls === 0 || isTurnRunning(oneMoreChat.id)) && Date.now() < deadline) {
				await new Promise((r) => setTimeout(r, 10));
			}
			assert.equal(calls, 1);

			const saved = stores.chatStore.getChat(oneMoreChat.id)!;
			const skipped = saved.messages.filter((m): m is LhMarkerMessage => m.role === "custom" && m.customType === "break-skipped");
			assert.equal(skipped.length, 1);
			assert.deepEqual(skipped[0]!.details, { toolCallId: "call_one_more", oneMoreQuestion: true });

			const notes = saved.messages.filter(
				(m): m is LhMarkerMessage =>
					m.role === "custom" && m.customType === "break-note" && (m.details as { kind?: unknown } | null)?.kind === "one-more-question",
			);
			assert.equal(notes.length, 1);
			assert.equal(notes[0]!.display, false);
			assert.equal(notes[0]!.content, expectedNoteText);
		} finally {
			piModels().deleteProvider(providerId);
		}
	});

	// plan 011 part 2: skip of a one-more-question offer returns 409 while a turn is running
	it("returns 409 on skip of a one-more-question offer while a turn is running", async () => {
		const chat = stores.chatStore.createChat("Running turn one more");
		const now = Date.now();
		stores.chatStore.saveMessages(chat.id, [
			{ ...newUserMessage("hi"), id: "u1", timestamp: now - 5 * MIN },
			{
				id: "a_call_om_run",
				role: "assistant",
				content: [{ type: "toolCall", id: "call_om_run", name: "suggest_break", arguments: { requestedBy: "window", oneMoreQuestion: true } }],
				stopReason: "toolUse",
				timestamp: now - 1000,
			} as never,
			{
				id: "r_call_om_run",
				role: "toolResult",
				toolCallId: "call_om_run",
				toolName: "suggest_break",
				content: [{ type: "text", text: "ok" }],
				details: { ok: true, requestedBy: "window", oneMoreQuestion: true },
				isError: false,
				timestamp: now - 500,
			} as never,
		]);
		assert.equal(beginTurn(chat.id), true);
		try {
			const res = await postBreak(chat.id, { input: { type: "skip", toolCallId: "call_om_run" } });
			assert.equal(res.status, 409);
			assert.deepEqual(await res.json(), { error: "A turn is running." });
		} finally {
			endTurn(chat.id);
		}
	});

	it("propagates handleChatInput failure on skip of a one-more-question offer", async () => {
		const prevSettings = stores.settingsStore.readSettings();
		stores.settingsStore.writeSettings({ version: 1 });
		const chat = stores.chatStore.createChat("Unconfigured model skip");
		const now = Date.now();
		stores.chatStore.saveMessages(chat.id, [
			{ ...newUserMessage("hi"), id: "u1", timestamp: now - 5 * MIN },
			{
				id: "a_call_om_err",
				role: "assistant",
				content: [{ type: "toolCall", id: "call_om_err", name: "suggest_break", arguments: { requestedBy: "window", oneMoreQuestion: true } }],
				stopReason: "toolUse",
				timestamp: now - 1000,
			} as never,
			{
				id: "r_call_om_err",
				role: "toolResult",
				toolCallId: "call_om_err",
				toolName: "suggest_break",
				content: [{ type: "text", text: "ok" }],
				details: { ok: true, requestedBy: "window", oneMoreQuestion: true },
				isError: false,
				timestamp: now - 500,
			} as never,
		]);
		try {
			const res = await postBreak(chat.id, { input: { type: "skip", toolCallId: "call_om_err" } });
			assert.equal(res.ok, false);
			assert.equal(res.status, 503);
			const saved = stores.chatStore.getChat(chat.id)!;
			assert.equal(saved.messages.some((m) => m.role === "custom" && m.customType === "break-skipped"), false);
		} finally {
			stores.settingsStore.writeSettings(prevSettings ?? { version: 1 });
		}
	});
});
