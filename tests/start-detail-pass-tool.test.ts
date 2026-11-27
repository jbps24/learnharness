import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CONVERSATION_TOOL_NAMES } from "../src/agent/teacher-agent.ts";
import { createProberTools, createTeacherTools } from "../src/agent/tools.ts";
import type { ChatRecord } from "../src/core/contracts.ts";
import { newAnswerResult, type LhMessage } from "../src/core/native-messages.ts";
import { newPassStartMessage } from "../src/core/passes.ts";
import type { ChatStore, JobStore } from "../src/core/ports.ts";

const T0 = 1_700_000_000_000;
const DEFAULT_BREAKS = { enabled: true, intervalMinutes: 45, lengthMinutes: 5, resetMinutes: 5 };

const SYNTHETIC_USAGE = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function fakeChatStore(messages: LhMessage[]): ChatStore {
	const record: ChatRecord = {
		id: "chat_1",
		title: "Test",
		createdAt: "2026-11-27T00:00:00.000Z",
		updatedAt: "2026-11-27T00:00:00.000Z",
		messages,
	};
	return {
		getChat: (id: string) => (id === record.id ? record : null),
	} as unknown as ChatStore;
}

function userMsg(id: string, timestamp: number): LhMessage {
	return { id, role: "user", content: "hi", timestamp };
}

function assistantCall(
	id: string,
	callId: string,
	name: string,
	args: Record<string, unknown>,
	timestamp: number,
): LhMessage {
	return {
		id,
		role: "assistant",
		content: [{ type: "toolCall", id: callId, name, arguments: args as never }],
		api: "faux",
		provider: "synthetic",
		model: "synthetic",
		usage: SYNTHETIC_USAGE,
		stopReason: "toolUse",
		timestamp,
	};
}

function toolResultMsg(
	id: string,
	toolCallId: string,
	toolName: string,
	details: unknown,
	timestamp: number,
): LhMessage {
	return {
		id,
		role: "toolResult",
		toolCallId,
		toolName,
		content: [{ type: "text", text: "ok" }],
		details: details as never,
		isError: false,
		timestamp,
	};
}

function teachQuizCall(id: string, callId: string, timestamp: number): LhMessage {
	return assistantCall(
		id,
		callId,
		"quiz",
		{
			question: "What is 2+2?",
			options: [{ label: "3" }, { label: "4" }],
			correctAnswer: "4",
			nodeId: "basics",
		},
		timestamp,
	);
}

function answeredQuiz(callId: string, timestamp: number): LhMessage[] {
	return [
		teachQuizCall(`m_${callId}`, callId, timestamp),
		{
			...newAnswerResult(callId, "quiz", {
				kind: "quiz",
				questionText: "What is 2+2?",
				dontKnow: false,
				answers: ["4"],
				answeredAt: "2026-11-27T00:00:00.000Z",
			}),
			timestamp: timestamp + 1,
		},
	];
}

function teacherToolsFor(messages: LhMessage[]) {
	return createTeacherTools({
		chatId: "chat_1",
		chatStore: fakeChatStore(messages),
		jobStore: {} as unknown as JobStore,
		spawn: () => {},
		breaks: () => DEFAULT_BREAKS,
		now: () => T0,
	});
}

async function execStartDetailPass(messages: LhMessage[]) {
	const tool = teacherToolsFor(messages).start_detail_pass;
	assert.ok(tool, "start_detail_pass must be registered in createTeacherTools");
	const res = await tool.execute("call_sdp_exec", {});
	const text = res.content[0]?.type === "text" ? res.content[0].text : "";
	return { text, details: res.details as { ok?: unknown } | undefined };
}

describe("start_detail_pass tool", () => {
	// plan 024 part 3: start_detail_pass is registered in the teacher registry next to suggest_break and in CONVERSATION_TOOL_NAMES, not in createProberTools
	it("is registered in createTeacherTools and CONVERSATION_TOOL_NAMES, not in createProberTools", () => {
		const chatStore = fakeChatStore([]);
		const jobStore = {} as unknown as JobStore;
		const spawn = () => {};
		const teacherTools = createTeacherTools({
			chatId: "chat_1",
			chatStore,
			jobStore,
			spawn,
			breaks: () => DEFAULT_BREAKS,
			now: () => T0,
		});
		const proberTools = createProberTools({
			chatId: "chat_1",
			chatStore,
			jobStore,
			spawn,
			deliver: () => {},
		});
		assert.ok("start_detail_pass" in teacherTools);
		assert.ok(!("start_detail_pass" in proberTools));
		assert.ok((CONVERSATION_TOOL_NAMES as readonly string[]).includes("start_detail_pass"));
	});

	// plan 024 part 3: start_detail_pass has no inputs
	it("takes no inputs", () => {
		const tool = teacherToolsFor([]).start_detail_pass;
		assert.ok(tool, "start_detail_pass must be registered in createTeacherTools");
		const props = (tool.parameters as { properties?: Record<string, unknown> }).properties ?? {};
		assert.equal(Object.keys(props).length, 0);
	});

	// plan 024 part 3: start_detail_pass succeeds in an overview pass when no question or offer is open
	it("succeeds in an overview pass when no question or offer is open", async () => {
		const messages: LhMessage[] = [
			userMsg("u1", T0),
			newPassStartMessage("overview", T0 + 500),
			...answeredQuiz("q1", T0 + 1000),
		];
		const res = await execStartDetailPass(messages);
		assert.equal(res.details?.ok, true);
	});

	// plan 024 part 3: start_detail_pass refuses when not in an overview pass
	it("refuses when not in an overview pass", async () => {
		const noPass = await execStartDetailPass([
			userMsg("u1", T0),
			...answeredQuiz("q1", T0 + 1000),
		]);
		assert.equal(noPass.details?.ok, false);

		const detailPass = await execStartDetailPass([
			userMsg("u1", T0),
			newPassStartMessage("detail", T0 + 500),
			...answeredQuiz("q1", T0 + 1000),
		]);
		assert.equal(detailPass.details?.ok, false);
	});

	// plan 024 part 3: start_detail_pass refuses when a question is unresolved
	it("refuses when a question is unresolved", async () => {
		const messages: LhMessage[] = [
			userMsg("u1", T0),
			newPassStartMessage("overview", T0 + 500),
			teachQuizCall("a1", "q1", T0 + 1000),
		];
		const res = await execStartDetailPass(messages);
		assert.equal(res.details?.ok, false);
	});

	// plan 024 part 3: start_detail_pass refuses when a detail-pass offer is already open
	it("refuses when a detail-pass offer is already open", async () => {
		const messages: LhMessage[] = [
			userMsg("u1", T0),
			newPassStartMessage("overview", T0 + 500),
			...answeredQuiz("q1", T0 + 1000),
			assistantCall("a_sdp", "sdp1", "start_detail_pass", {}, T0 + 2000),
			toolResultMsg("r_sdp", "sdp1", "start_detail_pass", { ok: true }, T0 + 2100),
		];
		const res = await execStartDetailPass(messages);
		assert.equal(res.details?.ok, false);
	});

	// plan 024 part 3: start_detail_pass reports a missing chat as ok:false
	it("refuses when the chat does not exist", async () => {
		const tool = createTeacherTools({
			chatId: "missing_chat",
			chatStore: fakeChatStore([]),
			jobStore: {} as unknown as JobStore,
			spawn: () => {},
			breaks: () => DEFAULT_BREAKS,
			now: () => T0,
		}).start_detail_pass;
		assert.ok(tool);
		const res = await tool.execute("call_sdp_missing", {});
		assert.equal((res.details as { ok?: unknown }).ok, false);
	});
});
