import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Usage } from "@earendil-works/pi-ai";
import { LESSON_RECORD_HEADER } from "../src/core/contracts/chat.ts";
import type { PlanTree } from "../src/core/contracts/plan.ts";
import { subscribe } from "../src/core/events.ts";
import { toLlmMessages, type ChatRecord, type LessonRecordDetails, type LhMarkerMessage, type LhMessage } from "../src/core/index.ts";
import type { ChatStore } from "../src/core/ports.ts";
import { ensureCompacted, type CompactionDeps } from "../src/server/compaction.ts";
import { runUnitCut } from "../src/server/unit-cut.ts";

function makeUnitsTree(unitCount = 8): PlanTree {
	const nodes = Array.from({ length: unitCount }, (_, i) => ({
		id: `n${i + 1}`,
		title: `Node ${i + 1}`,
	}));
	const edges = Array.from({ length: Math.max(0, unitCount - 1) }, (_, i) => ({
		from: `n${i + 1}`,
		to: `n${i + 2}`,
	}));
	const units = Array.from({ length: unitCount }, (_, i) => ({
		id: `u${i + 1}`,
		title: `Unit ${i + 1}`,
		nodeIds: [`n${i + 1}`],
	}));
	return { nodes, edges, units, version: 1 };
}

function userMsg(id: string, text = "ok"): LhMessage {
	return { id, role: "user", content: text, timestamp: 1 } as LhMessage;
}

function teachQuizMsg(id: string, nodeId: string): LhMessage {
	return {
		id,
		role: "assistant",
		content: [
			{ type: "text", text: `Checking ${nodeId}` },
			{ type: "toolCall", id: `call-${id}`, name: "quiz", arguments: { nodeId, question: `Q for ${nodeId}?` } },
		],
		timestamp: 2,
	} as unknown as LhMessage;
}

function lessonRecordMarker(
	id: string,
	firstKeptMessageId: string,
	finishedUnitIds: string[],
	currentUnitId: string,
): LhMarkerMessage {
	return {
		id,
		role: "custom",
		customType: "lesson-record",
		content: "Lesson record",
		display: true,
		details: {
			firstKeptMessageId,
			finishedUnitIds,
			currentUnitId,
			judgment: { learnerWide: "steady", commitments: "", nodes: {} },
			model: "test:model",
			tokensBefore: 100,
			at: "2026-11-29T00:00:00.000Z",
		},
		timestamp: 3,
	};
}

function createMemoryChatStore(initial: ChatRecord): ChatStore {
	const chats = new Map<string, ChatRecord>([[initial.id, initial]]);
	return {
		createChat: () => {
			throw new Error("not implemented");
		},
		getChat: (id) => chats.get(id) ?? null,
		listChats: () => [],
		retireReply: () => {
			throw new Error("retireReply is not used here");
		},
		saveMessages: (id, messages) => {
			const c = chats.get(id);
			if (c) c.messages = [...messages];
		},
		saveImageSnapshot: () => {},
		saveTree: (id, tree) => {
			const c = chats.get(id);
			if (c) c.tree = tree;
		},
		appendTurnUsage: (id, entry) => {
			const c = chats.get(id);
			if (!c) return;
			c.turns = [...(c.turns ?? []), entry];
		},
		appendExtractionUsage: () => {},
		saveSettings: () => {},
		renameChat: () => {
			throw new Error("not implemented");
		},
		deleteChat: () => false,
		updateSideChats: () => null,
		getCourseMaterial: () => null,
		setCourseMaterial: () => {},
		setFormulaSheet: () => {},
		setTeachingStyle: () => {},
		setArchived: () => { throw new Error("unused"); },
	};
}

const zeroUsage: Usage = {
	input: 10,
	output: 5,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 15,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function judgmentJson(
	nodes: Array<{ nodeId: string; learned: string; errorsCorrected?: string; openPoints?: string }>,
): string {
	return JSON.stringify({
		learnerWide: "steady",
		commitments: "",
		nodes: nodes.map((n) => ({
			nodeId: n.nodeId,
			learned: n.learned,
			errorsCorrected: n.errorsCorrected ?? "",
			openPoints: n.openPoints ?? "",
		})),
	});
}

function makeDeps(chatStore: ChatStore, summarize: CompactionDeps["summarize"]): CompactionDeps {
	return {
		chatStore,
		engine: {} as CompactionDeps["engine"],
		modelId: "test:model",
		kind: "teach",
		thresholdTokens: 100_000,
		systemPromptTokens: 100,
		summarize,
	};
}

function messageText(m: { content: unknown }): string {
	if (typeof m.content === "string") return m.content;
	if (!Array.isArray(m.content)) return "";
	return m.content
		.filter((b): b is { type: "text"; text: string } => typeof b === "object" && b !== null && (b as { type?: string }).type === "text")
		.map((b) => b.text)
		.join("\n");
}

describe("recap cut runner and trigger", () => {
	// plan 033 part 1: recorded lesson with u1..u7 finished and current u8, then runs in u3, u4, u6 -> one cut at first u6 tag, currentUnitId u6, finishedUnitIds unchanged, projection starts with new record
	it("runs one recap cut at the first u6 tag, keeps finishedUnitIds unchanged, and starts the projection with the new record", async () => {
		const chatId = "recap-cut-catchup";
		const tree = makeUnitsTree(8);
		const finished = ["u1", "u2", "u3", "u4", "u5", "u6", "u7"];
		const store = createMemoryChatStore({
			id: chatId,
			title: "Test",
			createdAt: "2026-11-29T00:00:00.000Z",
			updatedAt: "2026-11-29T00:00:00.000Z",
			tree,
			messages: [
				userMsg("m0"),
				teachQuizMsg("m1", "n8"),
				lessonRecordMarker("lr-prev", "m1", finished, "u8"),
				teachQuizMsg("m3", "n3"),
				teachQuizMsg("m4", "n3"),
				teachQuizMsg("m5", "n4"),
				teachQuizMsg("m6", "n4"),
				teachQuizMsg("m7", "n6"),
				teachQuizMsg("m8", "n6"),
			],
		});

		let calls = 0;
		const deps = makeDeps(store, async () => {
			calls++;
			return {
				summary: judgmentJson([
					{ nodeId: "n8", learned: "covered n8" },
					{ nodeId: "n3", learned: "recapped n3" },
					{ nodeId: "n4", learned: "recapped n4" },
				]),
				usage: zeroUsage,
			};
		});

		const runningUnits: Array<number | undefined> = [];
		const unsub = subscribe((event) => {
			if (event.type === "compaction-changed" && event.chatId === chatId && event.running) runningUnits.push(event.unit);
		});
		let res: "done" | "failed" | "skipped";
		try {
			res = await runUnitCut(deps, chatId);
		} finally {
			unsub();
		}

		assert.equal(res, "done");
		assert.equal(calls, 1);
		assert.deepEqual(runningUnits, [6]);

		const saved = store.getChat(chatId)!;
		const records = saved.messages.filter(
			(m): m is LhMarkerMessage & { details: LessonRecordDetails } => m.role === "custom" && m.customType === "lesson-record",
		);
		assert.equal(records.length, 2);
		const newest = records[1]!;
		assert.equal(newest.details.firstKeptMessageId, "m7");
		assert.equal(newest.details.currentUnitId, "u6");
		assert.deepEqual(newest.details.finishedUnitIds, finished);

		const llm = toLlmMessages(saved.messages);
		assert.ok(llm.length > 0);
		assert.equal(llm[0]!.role, "user");
		const headText = messageText(llm[0]!);
		assert.ok(headText.includes(LESSON_RECORD_HEADER));
		assert.ok(headText.includes("Current unit: Unit 6 · Unit 6"));
	});

	// plan 033 part 1: the judgment prompt of a recap cut is built from the recap facts (previous finished units kept)
	it("builds the recap cut's judgment prompt with the previous finished units", async () => {
		const chatId = "recap-cut-prompt";
		const tree = makeUnitsTree(8);
		const store = createMemoryChatStore({
			id: chatId,
			title: "Test",
			createdAt: "2026-11-29T00:00:00.000Z",
			updatedAt: "2026-11-29T00:00:00.000Z",
			tree,
			messages: [
				userMsg("m0"),
				teachQuizMsg("m1", "n8"),
				lessonRecordMarker("lr-prev", "m1", ["u1", "u2", "u3", "u4", "u5", "u6", "u7"], "u8"),
				teachQuizMsg("m3", "n3"),
				teachQuizMsg("m4", "n3"),
				teachQuizMsg("m5", "n6"),
				teachQuizMsg("m6", "n6"),
			],
		});
		const prompts: string[] = [];
		const deps = makeDeps(store, async (prompt) => {
			prompts.push(prompt);
			return { summary: judgmentJson([{ nodeId: "n8", learned: "covered n8" }, { nodeId: "n3", learned: "recapped n3" }]), usage: zeroUsage };
		});

		assert.equal(await runUnitCut(deps, chatId), "done");
		assert.equal(prompts.length, 1);
		assert.ok(prompts[0]!.includes("Unit 7 · Unit 7 (finished)"));
	});

	// plan 033 part 1: when a forward unit cut is due too (two tags in an unreached unit), the forward cut runs, not the recap cut
	it("prefers the forward unit cut when it is due together with a recap run", async () => {
		const chatId = "recap-cut-forward-precedence";
		const tree = makeUnitsTree(4);
		const store = createMemoryChatStore({
			id: chatId,
			title: "Test",
			createdAt: "2026-11-29T00:00:00.000Z",
			updatedAt: "2026-11-29T00:00:00.000Z",
			tree,
			messages: [
				userMsg("m0"),
				teachQuizMsg("m1", "n2"),
				lessonRecordMarker("lr-prev", "m1", ["u1"], "u2"),
				teachQuizMsg("m3", "n3"),
				teachQuizMsg("m4", "n3"),
			],
		});
		const deps = makeDeps(store, async () => ({
			summary: judgmentJson([{ nodeId: "n2", learned: "covered n2" }]),
			usage: zeroUsage,
		}));

		assert.equal(await runUnitCut(deps, chatId), "done");
		const records = store
			.getChat(chatId)!
			.messages.filter((m): m is LhMarkerMessage & { details: LessonRecordDetails } => m.role === "custom" && m.customType === "lesson-record");
		assert.equal(records.length, 2);
		assert.equal(records[1]!.details.currentUnitId, "u3");
		assert.deepEqual(records[1]!.details.finishedUnitIds, ["u1", "u2"]);
	});

	// plan 033 part 1: unitCutDueFor in src/server/compaction.ts counts recapCutDue and runs the cut through ensureCompacted
	it("triggers the recap cut via ensureCompacted even when context is under thresholdTokens", async () => {
		const chatId = "recap-cut-gate";
		const tree = makeUnitsTree(8);
		const finished = ["u1", "u2", "u3", "u4", "u5", "u6", "u7"];
		const store = createMemoryChatStore({
			id: chatId,
			title: "Test",
			createdAt: "2026-11-29T00:00:00.000Z",
			updatedAt: "2026-11-29T00:00:00.000Z",
			tree,
			messages: [
				userMsg("m0"),
				teachQuizMsg("m1", "n8"),
				lessonRecordMarker("lr-prev", "m1", finished, "u8"),
				teachQuizMsg("m3", "n3"),
				teachQuizMsg("m4", "n3"),
				teachQuizMsg("m5", "n6"),
				teachQuizMsg("m6", "n6"),
			],
		});

		let calls = 0;
		const deps = makeDeps(store, async () => {
			calls++;
			return {
				summary: judgmentJson([
					{ nodeId: "n8", learned: "covered n8" },
					{ nodeId: "n3", learned: "recapped n3" },
				]),
				usage: zeroUsage,
			};
		});

		await ensureCompacted(deps, chatId);
		assert.equal(calls, 1);

		const records = store
			.getChat(chatId)!
			.messages.filter((m): m is LhMarkerMessage & { details: LessonRecordDetails } => m.role === "custom" && m.customType === "lesson-record");
		assert.equal(records.length, 2);
		assert.equal(records[1]!.details.firstKeptMessageId, "m5");
		assert.equal(records[1]!.details.currentUnitId, "u6");
		assert.deepEqual(records[1]!.details.finishedUnitIds, finished);
	});

	// plan 033 part 1: a single hop and return -> no cut
	it("skips cutting on a single hop and return", async () => {
		const chatId = "recap-cut-single-hop";
		const tree = makeUnitsTree(8);
		const store = createMemoryChatStore({
			id: chatId,
			title: "Test",
			createdAt: "2026-11-29T00:00:00.000Z",
			updatedAt: "2026-11-29T00:00:00.000Z",
			tree,
			messages: [
				userMsg("m0"),
				teachQuizMsg("m1", "n6"),
				lessonRecordMarker("lr-prev", "m1", ["u1", "u2", "u3", "u4", "u5"], "u6"),
				teachQuizMsg("m3", "n6"),
				teachQuizMsg("m4", "n4"),
				teachQuizMsg("m5", "n6"),
				teachQuizMsg("m6", "n6"),
			],
		});

		let calls = 0;
		const deps = makeDeps(store, async () => {
			calls++;
			return { summary: judgmentJson([]), usage: zeroUsage };
		});

		const res = await runUnitCut(deps, chatId);
		assert.equal(res, "skipped");
		assert.equal(calls, 0);
		const records = store
			.getChat(chatId)!
			.messages.filter((m) => m.role === "custom" && m.customType === "lesson-record");
		assert.equal(records.length, 1);
	});

	// plan 033 part 1: a forward move into an unreached unit -> today's cut, unchanged
	it("runs today's forward unit cut unchanged on a single tag into an unreached unit", async () => {
		const chatId = "recap-cut-forward-unchanged";
		const tree = makeUnitsTree(4);
		const store = createMemoryChatStore({
			id: chatId,
			title: "Test",
			createdAt: "2026-11-29T00:00:00.000Z",
			updatedAt: "2026-11-29T00:00:00.000Z",
			tree,
			messages: [
				userMsg("m0"),
				teachQuizMsg("m1", "n2"),
				lessonRecordMarker("lr-prev", "m1", ["u1"], "u2"),
				teachQuizMsg("m3", "n3"),
			],
		});

		let calls = 0;
		const deps = makeDeps(store, async () => {
			calls++;
			return {
				summary: judgmentJson([{ nodeId: "n2", learned: "covered n2" }]),
				usage: zeroUsage,
			};
		});

		const res = await runUnitCut(deps, chatId);
		assert.equal(res, "done");
		assert.equal(calls, 1);

		const records = store
			.getChat(chatId)!
			.messages.filter((m): m is LhMarkerMessage & { details: LessonRecordDetails } => m.role === "custom" && m.customType === "lesson-record");
		assert.equal(records.length, 2);
		assert.equal(records[1]!.details.firstKeptMessageId, "m3");
		assert.equal(records[1]!.details.currentUnitId, "u3");
		assert.deepEqual(records[1]!.details.finishedUnitIds, ["u1", "u2"]);
	});
});
