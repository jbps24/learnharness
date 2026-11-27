import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import {
	createFauxCore,
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
	type FauxResponseStep,
} from "@earendil-works/pi-ai";
import { newMessageId, newUserMessage, type LhMessage } from "../src/core/native-messages.ts";
import { currentPass, newPassStartMessage } from "../src/core/passes.ts";
import type { ChatRecord } from "../src/core/contracts/chat.ts";
import type { PlanToolResult, PlanTree } from "../src/core/contracts/plan.ts";
import type { JobStore } from "../src/core/ports.ts";

const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-passes-seam-"));
process.env.LH_DATA_DIR = tmpDataDir;
process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";

const { PATHS } = await import("../config.ts");
const { teachTagProblem } = await import("../src/agent/tools.ts");
const { planTools } = await import("../src/agent/tools/plan.ts");
const { handleChatInput } = await import("../src/server/chat-handler.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
import type { PiEngine } from "../src/agent/models.ts";

after(() => {
	fs.rmSync(tmpDataDir, { recursive: true, force: true });
});

const THREE_UNIT_TREE: PlanTree = {
	nodes: [
		{ id: "n0", title: "Node 0" },
		{ id: "n1", title: "Node 1" },
		{ id: "n2", title: "Node 2" },
	],
	edges: [
		{ from: "n0", to: "n1" },
		{ from: "n1", to: "n2" },
	],
	units: [
		{ id: "u0", title: "Unit 0", nodeIds: ["n0"] },
		{ id: "u1", title: "Unit 1", nodeIds: ["n1"] },
		{ id: "u2", title: "Unit 2", nodeIds: ["n2"] },
	],
	version: 1,
};

const TWO_UNIT_MERMAID = [
	"graph TD",
	"  subgraph u0[Unit 0]",
	"    n0[Node 0]",
	"  end",
	"  subgraph u1[Unit 1]",
	"    n1[Node 1]",
	"  end",
	"  n0 --> n1",
].join("\n");

function quizCall(id: string, callId: string, nodeId: string): LhMessage {
	return {
		...fauxAssistantMessage(
			[
				fauxToolCall(
					"quiz",
					{
						type: "check",
						nodeId,
						question: `Check ${nodeId}?`,
						options: [{ label: "Yes" }, { label: "No" }],
						correctAnswer: "Yes",
					},
					{ id: callId },
				),
			],
			{ stopReason: "toolUse" },
		),
		id,
	};
}

function probeDoneHistory(): LhMessage[] {
	return [
		newUserMessage("Teach me."),
		{
			...fauxAssistantMessage([fauxToolCall("probe_done", {}, { id: "pd_1" })], { stopReason: "toolUse" }),
			id: newMessageId(),
		},
		{
			id: newMessageId(),
			role: "toolResult",
			toolCallId: "pd_1",
			toolName: "probe_done",
			content: [{ type: "text", text: "Probe complete." }],
			details: { ok: true },
			isError: false,
			timestamp: Date.now(),
		},
	];
}

function scriptedFactory(
	responses: FauxResponseStep[],
): NonNullable<Parameters<typeof handleChatInput>[2]> {
	const faux = createFauxCore({});
	faux.setResponses(responses);
	const engine: PiEngine = { model: faux.getModel(), streamFn: faux.streamSimple };
	return (opts) => createTeacherAgent(undefined, { engine, messages: opts.messages });
}

async function runTurn(
	chatId: string,
	input: Parameters<typeof handleChatInput>[1],
	factory: NonNullable<Parameters<typeof handleChatInput>[2]>,
): Promise<void> {
	const ack = await handleChatInput(chatId, input, factory);
	assert.equal(ack.status, 200, `expected 200 ack, got ${ack.status}`);
	const handle = runningTurn(chatId);
	if (handle) {
		await new Response(handle.subscribe()).text();
	}
}

function createChat(opts: {
	title: string;
	kind?: "practice";
	teachingStyle?: "overview-first";
	tree?: PlanTree;
	messages?: LhMessage[];
}) {
	const chat = chatStore.createChat(opts.title, opts.kind);
	chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
	if (opts.tree) chatStore.saveTree(chat.id, opts.tree);
	if (opts.messages) chatStore.saveMessages(chat.id, opts.messages);
	if (opts.teachingStyle) {
		const file = path.join(PATHS.chats, `${chat.id}.json`);
		const raw = JSON.parse(fs.readFileSync(file, "utf8")) as ChatRecord;
		raw.teachingStyle = opts.teachingStyle;
		fs.writeFileSync(file, JSON.stringify(raw, null, 2));
	}
	return chat;
}

function passStartMarkers(messages: readonly LhMessage[]) {
	return messages.filter((m) => m.role === "custom" && m.customType === "pass-start");
}

describe("passes seam", () => {
	// plan 024 part 3: teachTagProblem reads currentPassMessages so tags from an earlier pass do not advance the current unit
	it("teachTagProblem ignores tags from an earlier pass", () => {
		const chat = createChat({
			title: "teachTagProblem pass isolation",
			tree: THREE_UNIT_TREE,
			messages: [
				newPassStartMessage("overview", 100),
				quizCall("m1", "q1", "n1"),
				newPassStartMessage("detail", 200),
			],
		});
		const jobStore = { listJobs: () => [] } as unknown as JobStore;
		const ctx = { chatId: chat.id, chatStore, jobStore };

		const problem = teachTagProblem(ctx, "n2");
		assert.notEqual(problem, null, "unit 2 should be rejected when detail pass is still at unit 0");
		assert.equal(teachTagProblem(ctx, "n1"), null, "unit 1 is adjacent to unit 0 in the detail pass");
	});

	// plan 024 part 3: rewriteGuardProblem reads currentPassMessages so taught nodes from an earlier pass do not block plan_init rewrites
	it("rewriteGuardProblem ignores tags from an earlier pass", async () => {
		const chat = createChat({
			title: "rewriteGuardProblem pass isolation",
			tree: {
				...THREE_UNIT_TREE,
				nodes: THREE_UNIT_TREE.nodes.slice(0, 2),
				edges: [{ from: "n0", to: "n1" }],
				units: THREE_UNIT_TREE.units!.slice(0, 2),
			},
			messages: [
				newPassStartMessage("overview", 100),
				quizCall("m1", "q1", "n1"),
				newPassStartMessage("detail", 200),
				quizCall("m2", "q2", "n0"),
			],
		});
		const tools = planTools({ chatId: chat.id, chatStore });
		const res = await tools.plan_init!.execute("call_pi", { mermaid: TWO_UNIT_MERMAID });
		const details = res.details as PlanToolResult;
		assert.equal(details.ok, true, "n1 taught only in overview pass must not block rewriting u0/u1 in detail pass");
	});

	// plan 024 part 3: teachingStyle === "overview-first", probe done, no pass-start yet appends the overview pass-start marker in the write-ahead
	it("appends overview pass-start once when teachingStyle is overview-first and probe is done", async () => {
		const chat = createChat({
			title: "Overview-first session",
			teachingStyle: "overview-first",
			messages: probeDoneHistory(),
		});

		const scripted = scriptedFactory([
			() => fauxAssistantMessage([fauxText("First teaching reply.")]),
			() => fauxAssistantMessage([fauxText("Second teaching reply.")]),
		]);
		let seenAtAgentStart: { markers: number; pass: string | null } | null = null;
		const factory: typeof scripted = (opts) => {
			seenAtAgentStart ??= {
				markers: passStartMarkers(opts.messages).length,
				pass: currentPass(opts.messages),
			};
			return scripted(opts);
		};

		await runTurn(chat.id, { type: "text", text: "Let's start." }, factory);
		assert.deepEqual(seenAtAgentStart, { markers: 1, pass: "overview" }, "marker is in the write-ahead, before the agent runs");
		const afterTurn1 = chatStore.getChat(chat.id)!;
		assert.equal(passStartMarkers(afterTurn1.messages).length, 1);
		assert.equal(currentPass(afterTurn1.messages), "overview");

		await runTurn(chat.id, { type: "text", text: "Continue." }, factory);
		const afterTurn2 = chatStore.getChat(chat.id)!;
		assert.equal(passStartMarkers(afterTurn2.messages).length, 1);
	});

	// plan 024 part 3: no pass-start marker is appended when teachingStyle is absent (full depth)
	it("does not append pass-start when teachingStyle is absent", async () => {
		const chat = createChat({
			title: "Full depth session",
			messages: probeDoneHistory(),
		});

		const factory = scriptedFactory([
			() => fauxAssistantMessage([fauxText("Teaching reply.")]),
		]);

		await runTurn(chat.id, { type: "text", text: "Let's start." }, factory);
		const saved = chatStore.getChat(chat.id)!;
		assert.equal(passStartMarkers(saved.messages).length, 0);
	});

	// plan 024 part 3: no pass-start marker is appended before probe_done
	it("does not append pass-start before probe_done", async () => {
		const chat = createChat({
			title: "Probing overview-first session",
			teachingStyle: "overview-first",
			messages: [newUserMessage("Teach me.")],
		});

		const factory = scriptedFactory([
			() => fauxAssistantMessage([fauxText("Probing reply.")]),
		]);

		await runTurn(chat.id, { type: "text", text: "Hello." }, factory);
		const saved = chatStore.getChat(chat.id)!;
		assert.equal(passStartMarkers(saved.messages).length, 0);
	});

	// plan 024 part 3: no pass-start marker is appended when a pass-start marker already exists
	it("does not append pass-start when a pass-start marker already exists", async () => {
		const chat = createChat({
			title: "Already in detail pass",
			teachingStyle: "overview-first",
			messages: [...probeDoneHistory(), newPassStartMessage("detail", 500)],
		});

		const factory = scriptedFactory([
			() => fauxAssistantMessage([fauxText("Detail reply.")]),
		]);

		await runTurn(chat.id, { type: "text", text: "Continue." }, factory);
		const saved = chatStore.getChat(chat.id)!;
		assert.equal(passStartMarkers(saved.messages).length, 1);
		assert.equal(currentPass(saved.messages), "detail");
	});

	// plan 024 part 3: no pass-start marker is appended for practice sessions
	it("does not append pass-start for practice sessions", async () => {
		const chat = createChat({
			title: "Practice session",
			kind: "practice",
			teachingStyle: "overview-first",
			messages: probeDoneHistory(),
		});

		const factory = scriptedFactory([
			() => fauxAssistantMessage([fauxText("Practice reply.")]),
		]);

		await runTurn(chat.id, { type: "text", text: "Give me a problem." }, factory);
		const saved = chatStore.getChat(chat.id)!;
		assert.equal(passStartMarkers(saved.messages).length, 0);
	});
});
