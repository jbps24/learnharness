import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import type { Usage } from "@earendil-works/pi-ai";
import type { PlanTree } from "../src/core/contracts/plan.ts";
import type { ChatRecord, LessonRecordDetails, LhMarkerMessage, LhMessage } from "../src/core/index.ts";
import { newPassStartMessage } from "../src/core/passes.ts";
import type { ChatStore } from "../src/core/ports.ts";
import { passCutDue, unitCutDue } from "../src/core/units.ts";
import { prepareUnitCutDuringBreak } from "../src/server/break-cut-prep.ts";
import { ensureCompacted, type CompactionDeps } from "../src/server/compaction.ts";
import { preparedJudgments, runUnitCut } from "../src/server/unit-cut.ts";

function makeTree(withUnits = true): PlanTree {
	const base: PlanTree = {
		nodes: [
			{ id: "n1", title: "Node 1" },
			{ id: "n2", title: "Node 2" },
			{ id: "n3", title: "Node 3" },
		],
		edges: [
			{ from: "n1", to: "n2" },
			{ from: "n2", to: "n3" },
		],
		version: 1,
	};
	if (!withUnits) return base;
	return {
		...base,
		units: [
			{ id: "u1", title: "Unit 1", nodeIds: ["n1", "n2"] },
			{ id: "u2", title: "Unit 2", nodeIds: ["n3"] },
		],
	};
}

function userMsg(id: string, text = "ok"): LhMessage {
	return {
		id,
		role: "user",
		content: text,
		timestamp: 1,
	} as LhMessage;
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
	nodes: Record<string, { learned: string; errorsCorrected: string; openPoints: string }> = {},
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
			judgment: { learnerWide: "steady", commitments: "", nodes },
			model: "test:model",
			tokensBefore: 100,
			at: "2026-11-27T00:00:00.000Z",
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
	learnerWide = "steady",
	commitments = "",
): string {
	return JSON.stringify({
		learnerWide,
		commitments,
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

describe("passCutDue", () => {
	// plan 024 part 2: passCutDue requires newest pass-start to exist
	it("returns false when there is no pass-start marker even with teach tags", () => {
		const messages = [userMsg("m1"), teachQuizMsg("m2", "n1")];
		assert.equal(passCutDue(messages), false);
	});

	// plan 024 part 2: passCutDue requires at least one teach tag before newest pass-start; no cut on a fresh session's first marker
	it("returns false on a fresh session's first pass-start marker with no teach tags before it", () => {
		const messages = [newPassStartMessage("overview"), userMsg("m1")];
		assert.equal(passCutDue(messages), false);
	});

	// plan 024 part 2: passCutDue is true when newest pass-start exists, no lesson record after it, at least one teach tag before it
	it("returns true when newest pass-start has a teach tag before it and no lesson-record after it", () => {
		const messages = [userMsg("m1"), teachQuizMsg("m2", "n1"), newPassStartMessage("overview")];
		assert.equal(passCutDue(messages), true);
	});

	// plan 024 part 2: passCutDue is false when a lesson record exists after newest pass-start
	it("returns false when a lesson-record exists after the newest pass-start", () => {
		const passMarker = newPassStartMessage("detail");
		const record = lessonRecordMarker("lr1", passMarker.id, [], "u1");
		const messages = [userMsg("m1"), teachQuizMsg("m2", "n1"), passMarker, record, teachQuizMsg("m3", "n1")];
		assert.equal(passCutDue(messages), false);
	});

	// plan 024 part 2: passCutDue checks for a lesson record after the newest pass-start, not before it
	it("returns true when a prior lesson-record precedes newest pass-start and a teach tag precedes it", () => {
		const kept = teachQuizMsg("m3", "n3");
		const priorRecord = lessonRecordMarker("lr1", kept.id, ["u1"], "u2");
		const messages = [userMsg("m1"), teachQuizMsg("m2", "n1"), priorRecord, kept, newPassStartMessage("overview")];
		assert.equal(passCutDue(messages), true);
	});
});

describe("runUnitCut pass cut", () => {
	beforeEach(() => {
		preparedJudgments.clear();
	});

	// plan 024 part 2: runUnitCut cuts at marker k with finishedUnitIds [] and currentUnitId = first unit id
	it("cuts at the pass-start marker with empty finishedUnitIds and first unit id", async () => {
		const chatId = "pass-cut-at-marker";
		const tree = makeTree(true);
		const passMarker = newPassStartMessage("detail");
		const store = createMemoryChatStore({
			id: chatId,
			title: "Test",
			createdAt: "2026-11-27T00:00:00.000Z",
			updatedAt: "2026-11-27T00:00:00.000Z",
			tree,
			messages: [newPassStartMessage("overview"), userMsg("m1"), teachQuizMsg("m2", "n1"), passMarker],
		});

		let calls = 0;
		const deps = makeDeps(store, async () => {
			calls++;
			return { summary: judgmentJson([{ nodeId: "n1", learned: "overview of n1" }]), usage: zeroUsage };
		});

		const res = await runUnitCut(deps, chatId);
		assert.equal(res, "done");
		assert.equal(calls, 1);

		const marker = store.getChat(chatId)!.messages.find(
			(m): m is LhMarkerMessage & { details: LessonRecordDetails } => m.role === "custom" && m.customType === "lesson-record",
		);
		assert.ok(marker);
		assert.equal(marker.details.firstKeptMessageId, passMarker.id);
		assert.deepEqual(marker.details.finishedUnitIds, []);
		assert.equal(marker.details.currentUnitId, "u1");
		assert.deepEqual(marker.details.judgment.nodes.n1, {
			learned: "overview of n1",
			errorsCorrected: "",
			openPoints: "",
		});
	});

	// plan 024 part 2: runUnitCut sets currentUnitId to "" for a unit-less plan on pass cut
	it("cuts a unit-less plan at the pass-start marker with currentUnitId = \"\"", async () => {
		const chatId = "pass-cut-unitless";
		const tree = makeTree(false);
		const passMarker = newPassStartMessage("overview");
		const store = createMemoryChatStore({
			id: chatId,
			title: "Test",
			createdAt: "2026-11-27T00:00:00.000Z",
			updatedAt: "2026-11-27T00:00:00.000Z",
			tree,
			messages: [userMsg("m1"), teachQuizMsg("m2", "n1"), passMarker],
		});

		let calls = 0;
		const deps = makeDeps(store, async () => {
			calls++;
			return { summary: judgmentJson([{ nodeId: "n1", learned: "n1 covered" }]), usage: zeroUsage };
		});

		const res = await runUnitCut(deps, chatId);
		assert.equal(res, "done");
		assert.equal(calls, 1);

		const marker = store.getChat(chatId)!.messages.find(
			(m): m is LhMarkerMessage & { details: LessonRecordDetails } => m.role === "custom" && m.customType === "lesson-record",
		);
		assert.ok(marker);
		assert.equal(marker.details.firstKeptMessageId, passMarker.id);
		assert.deepEqual(marker.details.finishedUnitIds, []);
		assert.equal(marker.details.currentUnitId, "");
	});

	// plan 024 part 2: record carries merged judgment with taught ids in [s, k)
	it("carries merged judgment from previous lesson-record and taught tags in [s, k)", async () => {
		const chatId = "pass-cut-merged-judgment";
		const tree = makeTree(true);
		const kept = teachQuizMsg("m3", "n2");
		const priorRecord = lessonRecordMarker("lr-prev", kept.id, ["u1"], "u2", {
			n1: { learned: "prior n1", errorsCorrected: "", openPoints: "" },
		});
		const passMarker = newPassStartMessage("overview");
		const store = createMemoryChatStore({
			id: chatId,
			title: "Test",
			createdAt: "2026-11-27T00:00:00.000Z",
			updatedAt: "2026-11-27T00:00:00.000Z",
			tree,
			messages: [userMsg("m1"), teachQuizMsg("m2", "n1"), priorRecord, kept, passMarker],
		});

		const deps = makeDeps(store, async () => ({
			summary: judgmentJson([{ nodeId: "n2", learned: "new n2" }]),
			usage: zeroUsage,
		}));

		const res = await runUnitCut(deps, chatId);
		assert.equal(res, "done");

		const records = store
			.getChat(chatId)!
			.messages.filter((m): m is LhMarkerMessage & { details: LessonRecordDetails } => m.role === "custom" && m.customType === "lesson-record");
		assert.equal(records.length, 2);
		const newest = records[1]!;
		assert.equal(newest.details.firstKeptMessageId, passMarker.id);
		assert.deepEqual(newest.details.finishedUnitIds, []);
		assert.equal(newest.details.currentUnitId, "u1");
		assert.deepEqual(newest.details.judgment.nodes, {
			n1: { learned: "prior n1", errorsCorrected: "", openPoints: "" },
			n2: { learned: "new n2", errorsCorrected: "", openPoints: "" },
		});
	});

	// plan 024 part 2: taught ids are the tags in [s, k); a tag after the marker is excluded
	it("excludes teach tags at or after the pass-start marker from the taught ids", async () => {
		const chatId = "pass-cut-exclusive-bound";
		const tree = makeTree(true);
		const passMarker = newPassStartMessage("detail");
		const store = createMemoryChatStore({
			id: chatId,
			title: "Test",
			createdAt: "2026-11-27T00:00:00.000Z",
			updatedAt: "2026-11-27T00:00:00.000Z",
			tree,
			messages: [userMsg("m1"), teachQuizMsg("m2", "n1"), passMarker, teachQuizMsg("m3", "n3")],
		});

		const deps = makeDeps(store, async () => ({
			summary: judgmentJson([{ nodeId: "n1", learned: "only n1" }]),
			usage: zeroUsage,
		}));

		const res = await runUnitCut(deps, chatId);
		assert.equal(res, "done");

		const marker = store.getChat(chatId)!.messages.find(
			(m): m is LhMarkerMessage & { details: LessonRecordDetails } => m.role === "custom" && m.customType === "lesson-record",
		);
		assert.ok(marker);
		assert.equal(marker.details.firstKeptMessageId, passMarker.id);
		assert.deepEqual(Object.keys(marker.details.judgment.nodes), ["n1"]);
	});

	// plan 024 part 2: course notes ride after the marker as today
	it("appends the due course notes right after the lesson record of a pass cut", async () => {
		const chatId = "pass-cut-course-notes";
		const tree = makeTree(true);
		const passMarker = newPassStartMessage("detail");
		const store = createMemoryChatStore({
			id: chatId,
			title: "Test",
			createdAt: "2026-11-27T00:00:00.000Z",
			updatedAt: "2026-11-27T00:00:00.000Z",
			tree,
			messages: [userMsg("m1"), teachQuizMsg("m2", "n1"), passMarker],
			courseMaterial: {
				files: [
					{
						path: "/tmp/course.pdf",
						addedAt: "2026-11-27T00:00:00.000Z",
						via: "learner",
						binding: true,
						status: "assigned",
						category: "material",
					},
				],
				methods: [],
				conflicts: [],
			},
		});

		const deps = makeDeps(store, async () => ({
			summary: judgmentJson([{ nodeId: "n1", learned: "n1" }]),
			usage: zeroUsage,
		}));

		assert.equal(await runUnitCut(deps, chatId), "done");

		const messages = store.getChat(chatId)!.messages;
		const at = messages.findIndex((m) => m.role === "custom" && m.customType === "lesson-record");
		assert.ok(at >= 0);
		const next = messages[at + 1];
		assert.ok(next && next.role === "custom");
		assert.equal(next.customType, "course-files");
	});

	// plan 024 part 2: no cut on a fresh session's first marker
	it("skips cut on a fresh session's first pass-start marker", async () => {
		const chatId = "pass-cut-fresh";
		const tree = makeTree(true);
		const store = createMemoryChatStore({
			id: chatId,
			title: "Test",
			createdAt: "2026-11-27T00:00:00.000Z",
			updatedAt: "2026-11-27T00:00:00.000Z",
			tree,
			messages: [newPassStartMessage("overview"), userMsg("m1")],
		});

		let calls = 0;
		const deps = makeDeps(store, async () => {
			calls++;
			return { summary: "{}", usage: zeroUsage };
		});

		const res = await runUnitCut(deps, chatId);
		assert.equal(res, "skipped");
		assert.equal(calls, 0);
		assert.equal(
			store.getChat(chatId)!.messages.some((m) => m.role === "custom" && m.customType === "lesson-record"),
			false,
		);
	});

	// plan 024 part 2: no unit cut inside an overview pass
	it("does not unit-cut inside an overview pass when teach tags cross units", async () => {
		const chatId = "pass-cut-no-unit-cut-overview";
		const tree = makeTree(true);
		const messages = [
			newPassStartMessage("overview"),
			userMsg("m1"),
			teachQuizMsg("m2", "n1"),
			teachQuizMsg("m3", "n3"),
		];
		assert.equal(unitCutDue(tree, messages), false);

		const store = createMemoryChatStore({
			id: chatId,
			title: "Test",
			createdAt: "2026-11-27T00:00:00.000Z",
			updatedAt: "2026-11-27T00:00:00.000Z",
			tree,
			messages,
		});

		let calls = 0;
		const deps = makeDeps(store, async () => {
			calls++;
			return { summary: "{}", usage: zeroUsage };
		});

		const res = await runUnitCut(deps, chatId);
		assert.equal(res, "skipped");
		assert.equal(calls, 0);
	});

	// plan 024 part 2: unit cuts resume in the detail pass
	it("resumes unit cuts in the detail pass after the detail pass-start cut", async () => {
		const chatId = "pass-cut-resume-detail";
		const tree = makeTree(true);
		const detailStart = newPassStartMessage("detail");
		const detailRecord = lessonRecordMarker("lr-detail", detailStart.id, [], "u1");
		const messages = [
			newPassStartMessage("overview"),
			teachQuizMsg("m1", "n1"),
			detailStart,
			detailRecord,
			teachQuizMsg("m2", "n1"),
			teachQuizMsg("m3", "n3"),
		];
		assert.equal(unitCutDue(tree, messages), true);

		const store = createMemoryChatStore({
			id: chatId,
			title: "Test",
			createdAt: "2026-11-27T00:00:00.000Z",
			updatedAt: "2026-11-27T00:00:00.000Z",
			tree,
			messages,
		});

		let calls = 0;
		const deps = makeDeps(store, async () => {
			calls++;
			return { summary: judgmentJson([{ nodeId: "n1", learned: "detail n1" }]), usage: zeroUsage };
		});

		const res = await runUnitCut(deps, chatId);
		assert.equal(res, "done");
		assert.equal(calls, 1);

		const records = store
			.getChat(chatId)!
			.messages.filter((m): m is LhMarkerMessage & { details: LessonRecordDetails } => m.role === "custom" && m.customType === "lesson-record");
		assert.equal(records.length, 2);
		const newest = records[1]!;
		assert.equal(newest.details.firstKeptMessageId, "m3");
		assert.deepEqual(newest.details.finishedUnitIds, ["u1"]);
		assert.equal(newest.details.currentUnitId, "u2");
	});

	// plan 024 part 2: the unit boundary is searched in the current pass only
	it("ignores an overview-pass tag of the current unit when cutting in the detail pass", async () => {
		const chatId = "pass-cut-detail-scope";
		const tree = makeTree(true);
		const detailStart = newPassStartMessage("detail");
		const detailRecord = lessonRecordMarker("lr-detail", detailStart.id, [], "u1");
		const messages = [
			newPassStartMessage("overview"),
			teachQuizMsg("o1", "n1"),
			teachQuizMsg("o3", "n3"),
			detailStart,
			detailRecord,
			teachQuizMsg("d1", "n1"),
			teachQuizMsg("d3", "n3"),
		];
		const store = createMemoryChatStore({
			id: chatId,
			title: "Test",
			createdAt: "2026-11-27T00:00:00.000Z",
			updatedAt: "2026-11-27T00:00:00.000Z",
			tree,
			messages,
		});

		const deps = makeDeps(store, async () => ({
			summary: judgmentJson([{ nodeId: "n1", learned: "detail n1" }]),
			usage: zeroUsage,
		}));

		assert.equal(await runUnitCut(deps, chatId), "done");

		const records = store
			.getChat(chatId)!
			.messages.filter((m): m is LhMarkerMessage & { details: LessonRecordDetails } => m.role === "custom" && m.customType === "lesson-record");
		assert.equal(records.length, 2);
		const newest = records[1]!;
		assert.equal(newest.details.firstKeptMessageId, "d3");
		assert.deepEqual(newest.details.finishedUnitIds, ["u1"]);
		assert.equal(newest.details.currentUnitId, "u2");
		assert.equal(newest.details.judgment.nodes.n1?.learned, "detail n1");
	});
});

describe("ensureCompacted pass cut", () => {
	beforeEach(() => {
		preparedJudgments.clear();
	});

	// plan 024 part 2: unitCutDueFor is unitCutDue || passCutDue
	it("triggers pass cut via ensureCompacted when passCutDue is true even under threshold", async () => {
		const chatId = "ensure-compacted-pass-cut";
		const tree = makeTree(true);
		const passMarker = newPassStartMessage("overview");
		const store = createMemoryChatStore({
			id: chatId,
			title: "Test",
			createdAt: "2026-11-27T00:00:00.000Z",
			updatedAt: "2026-11-27T00:00:00.000Z",
			tree,
			messages: [userMsg("m1"), teachQuizMsg("m2", "n1"), passMarker],
		});

		let calls = 0;
		const deps = makeDeps(store, async () => {
			calls++;
			return { summary: judgmentJson([{ nodeId: "n1", learned: "n1 learned" }]), usage: zeroUsage };
		});

		await ensureCompacted(deps, chatId);
		assert.equal(calls, 1);
		const marker = store.getChat(chatId)!.messages.find(
			(m): m is LhMarkerMessage & { details: LessonRecordDetails } => m.role === "custom" && m.customType === "lesson-record",
		);
		assert.ok(marker);
		assert.equal(marker.details.firstKeptMessageId, passMarker.id);
	});

	// plan 024 part 2: no unit cut inside an overview pass
	it("does not trigger a unit cut via ensureCompacted inside an overview pass under threshold", async () => {
		const chatId = "ensure-compacted-overview-no-cut";
		const tree = makeTree(true);
		const store = createMemoryChatStore({
			id: chatId,
			title: "Test",
			createdAt: "2026-11-27T00:00:00.000Z",
			updatedAt: "2026-11-27T00:00:00.000Z",
			tree,
			messages: [newPassStartMessage("overview"), userMsg("m1"), teachQuizMsg("m2", "n1"), teachQuizMsg("m3", "n3")],
		});

		let calls = 0;
		const deps = makeDeps(store, async () => {
			calls++;
			return { summary: "{}", usage: zeroUsage };
		});

		await ensureCompacted(deps, chatId);
		assert.equal(calls, 0);
		assert.equal(
			store.getChat(chatId)!.messages.some((m) => m.role === "custom" && m.customType === "lesson-record"),
			false,
		);
	});
});

describe("prepareUnitCutDuringBreak pass cut", () => {
	beforeEach(() => {
		preparedJudgments.clear();
	});

	// plan 024 part 2: break-cut-prep skips in an overview pass
	it("skips break-cut preparation inside an overview pass even at unit end", async () => {
		const chatId = "break-prep-overview-skip";
		const tree = makeTree(true);
		const store = createMemoryChatStore({
			id: chatId,
			title: "Test",
			createdAt: "2026-11-27T00:00:00.000Z",
			updatedAt: "2026-11-27T00:00:00.000Z",
			tree,
			messages: [newPassStartMessage("overview"), userMsg("m1"), teachQuizMsg("m2", "n1"), teachQuizMsg("m3", "n2")],
		});

		let calls = 0;
		const deps = makeDeps(store, async () => {
			calls++;
			return { summary: judgmentJson([{ nodeId: "n1", learned: "ok" }]), usage: zeroUsage };
		});

		await prepareUnitCutDuringBreak(deps, chatId);
		assert.equal(calls, 0);
		assert.equal(preparedJudgments.has(chatId), false);
	});
});
