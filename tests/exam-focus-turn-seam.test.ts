import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import {
	createFauxCore,
	fauxAssistantMessage,
	fauxText,
	type FauxResponseStep,
} from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import type { LhMarkerMessage, LhMessage } from "../src/core/native-messages.ts";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-exam-focus-turn-"));
process.env.LH_DATA_DIR = TMP_DATA;
process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";

const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { handleChatInput } = await import("../src/server/chat-handler.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { newMessageId } = await import("../src/core/native-messages.ts");

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

function scriptedEngine(steps: (calls: Array<Array<{ role: string; content: unknown }>>) => FauxResponseStep[]): {
	engine: PiEngine;
	calls: Array<Array<{ role: string; content: unknown }>>;
} {
	const calls: Array<Array<{ role: string; content: unknown }>> = [];
	const faux = createFauxCore({});
	faux.setResponses(steps(calls));
	return { engine: { model: faux.getModel(), streamFn: faux.streamSimple }, calls };
}

function agentFactory(engine: PiEngine): Parameters<typeof handleChatInput>[2] {
	return (opts) => createTeacherAgent(undefined, { engine, messages: opts.messages });
}

async function runTurn(chatId: string, input: Parameters<typeof handleChatInput>[1], engine: PiEngine): Promise<void> {
	const res = await handleChatInput(chatId, input, agentFactory(engine));
	assert.equal(res.status, 200);
	const handle = runningTurn(chatId);
	if (handle) await new Response(handle.subscribe()).text();
}

function createConfiguredChat(title: string, kind?: "practice") {
	const chat = chatStore.createChat(title, kind);
	chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
	return chat;
}

function examFocusMarkers(messages: readonly LhMessage[]): LhMarkerMessage[] {
	return messages.filter((m): m is LhMarkerMessage => m.role === "custom" && m.customType === "exam-focus");
}

function probeDoneMessages(): LhMessage[] {
	return [
		{
			id: newMessageId(),
			role: "user",
			content: [{ type: "text", text: "Start" }],
			timestamp: 1,
		} as LhMessage,
		{
			id: newMessageId(),
			role: "assistant",
			content: [{ type: "toolCall", id: "call-probe", name: "probe_done", arguments: { summary: "ready" } }],
			timestamp: 2,
		} as unknown as LhMessage,
		{
			id: newMessageId(),
			role: "toolResult",
			toolCallId: "call-probe",
			toolName: "probe_done",
			content: [{ type: "text", text: "ok" }],
			isError: false,
			timestamp: 3,
		} as LhMessage,
	];
}

describe("exam focus turn seam", () => {
	// plan 025 part 2: notes ride learner inputs in teaching sessions in every phase (probe included)
	it("appends exam-focus note on probe-phase learner input without a plan tree", async () => {
		const chat = createConfiguredChat("probe exam focus");
		chatStore.setCourseMaterial(chat.id, {
			files: [],
			methods: [],
			conflicts: [],
			examFocus: "matrix diagonalization",
		});

		const { engine, calls } = scriptedEngine((recorded) => [
			(ctx) => {
				recorded.push(ctx.messages.map((m) => ({ role: m.role, content: (m as { content: unknown }).content })));
				return fauxAssistantMessage([fauxText("Let's probe your background.")]);
			},
		]);

		await runTurn(chat.id, { type: "text", text: "Help me prepare" }, engine);

		const markers = examFocusMarkers(chatStore.getChat(chat.id)?.messages ?? []);
		assert.equal(markers.length, 1);
		assert.equal((markers[0]?.details as { text?: string })?.text, "matrix diagonalization");
		assert.match(markers[0]?.content ?? "", /\[Exam focus\].*matrix diagonalization/);
		assert.ok(calls[0]?.some((m) => JSON.stringify(m.content).includes("matrix diagonalization")));
	});

	// plan 025 part 2: append examFocusNotesFor(...) on learner inputs for teaching turns and avoid duplicates when unchanged
	it("appends exam-focus note on teach-phase learner input and skips duplicate when unchanged", async () => {
		const chat = createConfiguredChat("teach exam focus");
		chatStore.saveMessages(chat.id, probeDoneMessages());
		chatStore.saveTree(chat.id, {
			nodes: [{ id: "n1", title: "Eigenvalues" }],
			edges: [],
			version: 1,
		});
		chatStore.setCourseMaterial(chat.id, {
			files: [],
			methods: [],
			conflicts: [],
			examFocus: "written proofs",
		});

		const { engine } = scriptedEngine(() => [
			() => fauxAssistantMessage([fauxText("Turn 1")]),
			() => fauxAssistantMessage([fauxText("Turn 2")]),
		]);

		await runTurn(chat.id, { type: "text", text: "First question" }, engine);
		await runTurn(chat.id, { type: "text", text: "Second question" }, engine);

		const markers = examFocusMarkers(chatStore.getChat(chat.id)?.messages ?? []);
		assert.equal(markers.length, 1);
		assert.equal((markers[0]?.details as { text?: string })?.text, "written proofs");
	});

	// plan 025 part 2 & owner decision 4: changing or removing examFocus mid-lesson applies from the next turn on
	it("delivers updated and removal exam-focus notes on subsequent learner turns", async () => {
		const chat = createConfiguredChat("mid-lesson exam focus");
		chatStore.saveMessages(chat.id, probeDoneMessages());
		chatStore.setCourseMaterial(chat.id, {
			files: [],
			methods: [],
			conflicts: [],
			examFocus: "initial focus",
		});

		const { engine } = scriptedEngine(() => [
			() => fauxAssistantMessage([fauxText("Turn 1")]),
			() => fauxAssistantMessage([fauxText("Turn 2")]),
			() => fauxAssistantMessage([fauxText("Turn 3")]),
		]);

		await runTurn(chat.id, { type: "text", text: "Turn 1" }, engine);

		chatStore.setCourseMaterial(chat.id, {
			files: [],
			methods: [],
			conflicts: [],
			examFocus: "updated focus",
		});
		await runTurn(chat.id, { type: "text", text: "Turn 2" }, engine);

		chatStore.setCourseMaterial(chat.id, {
			files: [],
			methods: [],
			conflicts: [],
			examFocus: "",
		});
		await runTurn(chat.id, { type: "text", text: "Turn 3" }, engine);

		const markers = examFocusMarkers(chatStore.getChat(chat.id)?.messages ?? []);
		assert.equal(markers.length, 3);
		assert.equal((markers[0]?.details as { text?: string })?.text, "initial focus");
		assert.equal((markers[1]?.details as { text?: string })?.text, "updated focus");
		assert.equal((markers[2]?.details as { text?: string })?.text, "");
		assert.match(markers[2]?.content ?? "", /removed the exam focus/);
	});

	// plan 025 part 2: notes ride learner inputs in practice sessions beside practiceCourseNotesFor
	it("appends practice exam-focus note on practice learner input", async () => {
		const chat = createConfiguredChat("practice exam focus", "practice");
		chatStore.setCourseMaterial(chat.id, {
			files: [],
			methods: [],
			conflicts: [],
			propositionMethods: [],
			examFocus: "timed multiple choice",
		});

		const { engine, calls } = scriptedEngine((recorded) => [
			(ctx) => {
				recorded.push(ctx.messages.map((m) => ({ role: m.role, content: (m as { content: unknown }).content })));
				return fauxAssistantMessage([fauxText("Practice problem 1")]);
			},
		]);

		await runTurn(chat.id, { type: "text", text: "Give me a problem" }, engine);

		const markers = examFocusMarkers(chatStore.getChat(chat.id)?.messages ?? []);
		assert.equal(markers.length, 1);
		assert.equal((markers[0]?.details as { text?: string })?.text, "timed multiple choice");
		assert.match(markers[0]?.content ?? "", /Shape problems like the exam asks/);
		assert.ok(calls[0]?.some((m) => JSON.stringify(m.content).includes("timed multiple choice")));
	});

	// plan 025 part 2: examFocusNotesFor rides learner inputs only (not continue)
	it("does not append exam-focus note on non-learner continue input", async () => {
		const chat = createConfiguredChat("continue exam focus");
		chatStore.saveMessages(chat.id, [
			{
				id: newMessageId(),
				role: "user",
				content: [{ type: "text", text: "Earlier" }],
				timestamp: 1,
			} as LhMessage,
		]);
		chatStore.setCourseMaterial(chat.id, {
			files: [],
			methods: [],
			conflicts: [],
			examFocus: "only on learner inputs",
		});

		const { engine } = scriptedEngine(() => [
			() => fauxAssistantMessage([fauxText("Continued")]),
		]);

		await runTurn(chat.id, { type: "continue" }, engine);

		const markers = examFocusMarkers(chatStore.getChat(chat.id)?.messages ?? []);
		assert.equal(markers.length, 0);
	});
});
