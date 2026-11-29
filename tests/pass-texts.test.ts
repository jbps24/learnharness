import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { createTeacherTools } from "../src/agent/tools.ts";
import type { ChatRecord, PlanTree } from "../src/core/contracts.ts";
import { newAnswerResult, toLlmMessages, type LhMessage } from "../src/core/native-messages.ts";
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

const TREE_3: PlanTree = {
	nodes: [
		{ id: "a", title: "Alpha" },
		{ id: "b", title: "Beta" },
		{ id: "c", title: "Gamma" },
	],
	edges: [
		{ from: "a", to: "b" },
		{ from: "b", to: "c" },
	],
	version: 1,
};

const TREE_2: PlanTree = {
	nodes: [
		{ id: "a", title: "Alpha" },
		{ id: "b", title: "Beta" },
	],
	edges: [{ from: "a", to: "b" }],
	version: 1,
};

const EXPECTED_TEACHER_FRAGMENT = `## Passes

Some lessons run Overview first: the whole plan once briefly (the overview pass), then once in depth (the detail pass). A [Session note] says when a pass starts; the lesson record names the current pass. Lessons without passes ignore this section.

**Overview pass.** Every node in plan order, one short turn each: its core idea, its key result in the course notation, and what it is needed for. Then exactly one check on that gist (\`type\` "check"). A miss gets a one-line correction and you move on; the detail pass repairs it. No predictions, no step-by-step derivations. When the last node's check is answered, sum up the overview in one line, call \`start_detail_pass\` and end your turn.

**Detail pass.** The full method above, from the first node of unit 1. Measure before teaching: a node the learner still holds gets its check and you move on; slow down where the overview check missed or the record shows open points. When the last node is closed, close the lesson and suggest a practice session for exam-style problems.

**Presenting the plan** in an Overview-first lesson: say in one sentence that the lesson runs through the map twice, first briefly, then in depth.`;

function fakeChatStore(messages: LhMessage[], tree?: PlanTree): ChatStore {
	const record: ChatRecord = {
		id: "chat_1",
		title: "Test",
		createdAt: "2026-11-27T00:00:00.000Z",
		updatedAt: "2026-11-27T00:00:00.000Z",
		messages,
		...(tree ? { tree } : {}),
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

function teachQuizCall(id: string, callId: string, nodeId: string, timestamp: number): LhMessage {
	return assistantCall(
		id,
		callId,
		"quiz",
		{
			question: "What is 2+2?",
			options: [{ label: "3" }, { label: "4" }],
			correctAnswer: "4",
			nodeId,
		},
		timestamp,
	);
}

function answeredQuiz(callId: string, nodeId: string, timestamp: number): LhMessage[] {
	return [
		teachQuizCall(`m_${callId}`, callId, nodeId, timestamp),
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

async function execStartDetailPass(messages: LhMessage[], tree?: PlanTree) {
	const tool = createTeacherTools({
		chatId: "chat_1",
		chatStore: fakeChatStore(messages, tree),
		jobStore: {} as unknown as JobStore,
		spawn: () => {},
		breaks: () => DEFAULT_BREAKS,
		now: () => T0,
	}).start_detail_pass;
	assert.ok(tool, "start_detail_pass must be registered in createTeacherTools");
	const res = await tool.execute("call_sdp_exec", {});
	const text = res.content[0]?.type === "text" ? res.content[0].text : "";
	return { text, details: res.details as { ok?: unknown } | undefined };
}

describe("pass texts", () => {
	// plan 024 part 6: newPassStartMessage('overview') sets content to '[Session note] The overview pass starts now, at the first node of unit 1.'
	it("sets overview pass-start content to the confirmed session note", () => {
		const m = newPassStartMessage("overview", T0);
		assert.equal(m.content, "[Session note] The overview pass starts now, at the first node of unit 1.");
	});

	// plan 024 part 6: newPassStartMessage('detail') sets content to '[Session note] The detail pass starts now, at the first node of unit 1.'
	it("sets detail pass-start content to the confirmed session note", () => {
		const m = newPassStartMessage("detail", T0);
		assert.equal(m.content, "[Session note] The detail pass starts now, at the first node of unit 1.");
	});

	// plan 024 part 6: both pass-start marker notes reach the teacher's model input like break-ended
	it("delivers both pass-start notes to the teacher's model input via toLlmMessages", () => {
		const llmOverview = toLlmMessages([newPassStartMessage("overview", T0)]);
		assert.equal(llmOverview.length, 1);
		assert.equal(llmOverview[0]?.role, "user");
		assert.deepEqual(llmOverview[0]?.content, [
			{ type: "text", text: "[Session note] The overview pass starts now, at the first node of unit 1." },
		]);

		const llmDetail = toLlmMessages([newPassStartMessage("detail", T0)]);
		assert.equal(llmDetail.length, 1);
		assert.equal(llmDetail[0]?.role, "user");
		assert.deepEqual(llmDetail[0]?.content, [
			{ type: "text", text: "[Session note] The detail pass starts now, at the first node of unit 1." },
		]);
	});

	// plan 024 part 6: src/agent/prompts/teacher/15-passes.md equals the confirmed teacher fragment
	it("teacher prompt fragment 15-passes.md matches the confirmed text", () => {
		const actual = fs.readFileSync(path.resolve("src/agent/prompts/teacher/15-passes.md"), "utf8").trim();
		assert.equal(actual, EXPECTED_TEACHER_FRAGMENT);
	});

	// plan 024 part 6: start_detail_pass refuses with 'This lesson is not in an overview pass.' outside an overview pass
	it("refuses with exact text when not in an overview pass", async () => {
		const noPass = await execStartDetailPass([userMsg("u1", T0), ...answeredQuiz("q1", "a", T0 + 100)], TREE_2);
		assert.equal(noPass.details?.ok, false);
		assert.equal(noPass.text, "This lesson is not in an overview pass.");

		const detailPass = await execStartDetailPass(
			[userMsg("u1", T0), newPassStartMessage("detail", T0 + 50), ...answeredQuiz("q1", "a", T0 + 100)],
			TREE_2,
		);
		assert.equal(detailPass.details?.ok, false);
		assert.equal(detailPass.text, "This lesson is not in an overview pass.");
	});

	// plan 024 part 6: start_detail_pass refuses with 'The overview has not reached every node yet: {ids}.' with ids in tree order when any node is not current or visited in the current pass
	it("refuses with missing node ids in tree order when overview has not reached every node", async () => {
		const messages: LhMessage[] = [
			userMsg("u1", T0),
			...answeredQuiz("q_pre", "b", T0 + 100),
			newPassStartMessage("overview", T0 + 200),
			...answeredQuiz("q_a", "a", T0 + 300),
		];
		const res = await execStartDetailPass(messages, TREE_3);
		assert.equal(res.details?.ok, false);
		assert.equal(res.text, "The overview has not reached every node yet: b, c.");
	});

	// plan 024 part 6: missing-nodes guard is checked after not-overview and before open-question
	it("checks the missing-nodes guard before the open-question guard", async () => {
		const messages: LhMessage[] = [
			userMsg("u1", T0),
			newPassStartMessage("overview", T0 + 200),
			teachQuizCall("m_qa", "q_a", "a", T0 + 300),
		];
		const res = await execStartDetailPass(messages, TREE_3);
		assert.equal(res.details?.ok, false);
		assert.equal(res.text, "The overview has not reached every node yet: b, c.");
	});

	// plan 024 part 6: start_detail_pass refuses with 'A question is still open. Offer the detail pass after it is answered.' when all nodes are reached but a question is open
	it("refuses with exact text when a question is still open after all nodes are reached", async () => {
		const messages: LhMessage[] = [
			userMsg("u1", T0),
			newPassStartMessage("overview", T0 + 200),
			...answeredQuiz("q_a", "a", T0 + 300),
			teachQuizCall("m_qb", "q_b", "b", T0 + 400),
		];
		const res = await execStartDetailPass(messages, TREE_2);
		assert.equal(res.details?.ok, false);
		assert.equal(res.text, "A question is still open. Offer the detail pass after it is answered.");
	});

	// plan 024 part 6: start_detail_pass refuses with 'A detail-pass offer is already open.' when an offer is already open
	it("refuses with exact text when a detail-pass offer is already open", async () => {
		const messages: LhMessage[] = [
			userMsg("u1", T0),
			newPassStartMessage("overview", T0 + 200),
			...answeredQuiz("q_a", "a", T0 + 300),
			...answeredQuiz("q_b", "b", T0 + 400),
			assistantCall("a_sdp", "sdp1", "start_detail_pass", {}, T0 + 500),
			toolResultMsg("r_sdp", "sdp1", "start_detail_pass", { ok: true }, T0 + 510),
		];
		const res = await execStartDetailPass(messages, TREE_2);
		assert.equal(res.details?.ok, false);
		assert.equal(res.text, "A detail-pass offer is already open.");
	});

	// plan 024 part 6: start_detail_pass succeeds with 'Detail pass offered. End your turn now; the learner chooses in the app.' when all nodes are current or visited in the current pass
	it("succeeds with exact text once all nodes are current or visited and no question or offer is open", async () => {
		const messages: LhMessage[] = [
			userMsg("u1", T0),
			newPassStartMessage("overview", T0 + 200),
			...answeredQuiz("q_a", "a", T0 + 300),
			...answeredQuiz("q_b", "b", T0 + 400),
		];
		const res = await execStartDetailPass(messages, TREE_2);
		assert.equal(res.details?.ok, true);
		assert.equal(res.text, "Detail pass offered. End your turn now; the learner chooses in the app.");
	});
});
