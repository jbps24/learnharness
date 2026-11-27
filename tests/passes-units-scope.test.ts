import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { LhMarkerMessage, LhMessage } from "../src/core/native-messages.ts";
import { newPassStartMessage } from "../src/core/passes.ts";
import { atUnitEnd, currentUnitIndex, finishedUnitIds, unitCutDue } from "../src/core/units.ts";
import { derivePlanStatuses, derivePlanStatusesLh, type PlanTree } from "../src/core/contracts/plan.ts";
import { projectView } from "../src/core/view.ts";

const treeWithUnits: PlanTree = {
	version: 1,
	nodes: [
		{ id: "n1", title: "Node 1" },
		{ id: "n2", title: "Node 2" },
		{ id: "n3", title: "Node 3" },
	],
	edges: [],
	units: [
		{ id: "u1", title: "Unit 1", nodeIds: ["n1"] },
		{ id: "u2", title: "Unit 2", nodeIds: ["n2", "n3"] },
	],
};

const flatTree: PlanTree = {
	version: 1,
	nodes: [
		{ id: "n1", title: "Node 1" },
		{ id: "n2", title: "Node 2" },
	],
	edges: [],
};

const teachQuiz = (id: string, callId: string, nodeId: string): LhMessage =>
	({
		id,
		role: "assistant",
		content: [{ type: "toolCall", id: callId, name: "quiz", arguments: { nodeId, question: "Q?" } }],
		stopReason: "toolUse",
		timestamp: 1,
	}) as never;

const lessonRecord = (id: string, firstKeptMessageId: string, finished: string[], currentUnitId: string): LhMarkerMessage => ({
	id,
	role: "custom",
	customType: "lesson-record",
	content: "",
	display: true,
	details: {
		firstKeptMessageId,
		finishedUnitIds: finished,
		currentUnitId,
		judgment: { learnerWide: "", commitments: "", nodes: {} },
		at: "2026-11-27T00:00:00.000Z",
	},
	timestamp: 2,
});

describe("passes units and plan status scoping", () => {
	// plan 024 part 1: currentUnitIndex is unchanged when no pass-start marker exists
	it("currentUnitIndex unchanged without pass-start", () => {
		const msgs = [teachQuiz("a1", "c1", "n2")];
		assert.equal(currentUnitIndex(treeWithUnits, msgs), 1);
	});

	// plan 024 part 1: currentUnitIndex resets to 0 after a pass-start marker until a new teach tag appears
	it("currentUnitIndex resets after pass-start", () => {
		const msgs: LhMessage[] = [
			teachQuiz("a1", "c1", "n2"),
			newPassStartMessage("detail", 100),
		];
		assert.equal(currentUnitIndex(treeWithUnits, msgs), 0);
		assert.equal(currentUnitIndex(treeWithUnits, [...msgs, teachQuiz("a2", "c2", "n3")]), 1);
	});

	// plan 024 part 1: currentUnitIndex returns null when tree has no units even with pass-start
	it("currentUnitIndex returns null without units even with pass-start", () => {
		const msgs: LhMessage[] = [newPassStartMessage("overview", 100), teachQuiz("a1", "c1", "n1")];
		assert.equal(currentUnitIndex(flatTree, msgs), null);
	});

	// plan 024 part 1: finishedUnitIds returns lesson-record finishedUnitIds when no pass-start marker exists
	it("finishedUnitIds unchanged without pass-start", () => {
		const kept = teachQuiz("a2", "c2", "n2");
		const msgs: LhMessage[] = [
			teachQuiz("a1", "c1", "n1"),
			kept,
			lessonRecord("lr1", kept.id, ["u1"], "u2"),
		];
		assert.deepEqual(finishedUnitIds(msgs), ["u1"]);
	});

	// plan 024 part 1: finishedUnitIds ignores lesson-records before the newest pass-start marker
	it("finishedUnitIds ignores lesson-record before newest pass-start", () => {
		const kept = teachQuiz("a2", "c2", "n2");
		const msgs: LhMessage[] = [
			teachQuiz("a1", "c1", "n1"),
			kept,
			lessonRecord("lr1", kept.id, ["u1"], "u2"),
			newPassStartMessage("detail", 100),
		];
		assert.deepEqual(finishedUnitIds(msgs), []);
	});

	// plan 024 part 1: finishedUnitIds reads a lesson-record placed after the newest pass-start marker
	it("finishedUnitIds reads lesson-record after newest pass-start", () => {
		const kept = teachQuiz("a2", "c2", "n2");
		const msgs: LhMessage[] = [
			newPassStartMessage("detail", 100),
			teachQuiz("a1", "c1", "n1"),
			kept,
			lessonRecord("lr1", kept.id, ["u1"], "u2"),
		];
		assert.deepEqual(finishedUnitIds(msgs), ["u1"]);
	});

	// plan 024 part 1: unitCutDue is always false inside an overview pass even when currentUnitIndex > finishedUnitIds.length
	it("unitCutDue is false in overview pass", () => {
		const msgs: LhMessage[] = [
			newPassStartMessage("overview", 100),
			teachQuiz("a1", "c1", "n1"),
			teachQuiz("a2", "c2", "n2"),
		];
		assert.equal(unitCutDue(treeWithUnits, msgs), false);
	});

	// plan 024 part 1: unitCutDue is true in a detail pass when currentUnitIndex exceeds finishedUnitIds.length
	it("unitCutDue is true in detail pass when currentUnitIndex > finishedUnitIds.length", () => {
		const msgs: LhMessage[] = [
			newPassStartMessage("overview", 100),
			teachQuiz("a1", "c1", "n1"),
			newPassStartMessage("detail", 200),
			teachQuiz("a2", "c2", "n2"),
		];
		assert.equal(unitCutDue(treeWithUnits, msgs), true);
	});

	// plan 024 part 1: unitCutDue is unchanged when no pass-start marker exists
	it("unitCutDue unchanged without pass-start", () => {
		const msgs: LhMessage[] = [teachQuiz("a1", "c1", "n2")];
		assert.equal(unitCutDue(treeWithUnits, msgs), true);
	});

	// plan 024 part 1: atUnitEnd is pass-scoped and ignores nodes taught before the newest pass-start marker
	it("atUnitEnd ignores nodes taught before newest pass-start", () => {
		const msgs: LhMessage[] = [
			teachQuiz("a1", "c1", "n1"),
			newPassStartMessage("detail", 100),
		];
		assert.equal(atUnitEnd(treeWithUnits, msgs), false);
		assert.equal(atUnitEnd(treeWithUnits, [...msgs, teachQuiz("a2", "c2", "n1")]), true);
	});

	// plan 024 part 1: atUnitEnd is unchanged when no pass-start marker exists
	it("atUnitEnd unchanged without pass-start", () => {
		assert.equal(atUnitEnd(treeWithUnits, [teachQuiz("a1", "c1", "n1")]), true);
	});

	// plan 024 part 1: derivePlanStatusesLh is unchanged when no pass-start marker exists
	it("derivePlanStatusesLh unchanged without pass-start", () => {
		const msgs = [teachQuiz("a1", "c1", "n1"), teachQuiz("a2", "c2", "n2")];
		const statuses = derivePlanStatusesLh(treeWithUnits, msgs);
		assert.equal(statuses.current, "n2");
		assert.deepEqual(statuses.visited, new Set(["n1"]));
	});

	// plan 024 part 1: derivePlanStatusesLh resets current and visited after a pass-start marker
	it("derivePlanStatusesLh resets after pass-start", () => {
		const msgs: LhMessage[] = [
			teachQuiz("a1", "c1", "n1"),
			teachQuiz("a2", "c2", "n2"),
			newPassStartMessage("detail", 100),
		];
		const emptyAfterReset = derivePlanStatusesLh(treeWithUnits, msgs);
		assert.equal(emptyAfterReset.current, null);
		assert.deepEqual(emptyAfterReset.visited, new Set());

		const afterNewTag = derivePlanStatusesLh(treeWithUnits, [...msgs, teachQuiz("a3", "c3", "n1")]);
		assert.equal(afterNewTag.current, "n1");
		assert.deepEqual(afterNewTag.visited, new Set());
	});

	// plan 024 part 1: position readers scope to the newest pass-start, not the first
	it("position readers scope to the newest pass-start with several passes", () => {
		const kept = teachQuiz("a2", "c2", "n2");
		const msgs: LhMessage[] = [
			newPassStartMessage("overview", 100),
			teachQuiz("a1", "c1", "n1"),
			kept,
			lessonRecord("lr1", kept.id, ["u1"], "u2"),
			newPassStartMessage("detail", 200),
		];
		assert.deepEqual(finishedUnitIds(msgs), []);
		assert.equal(currentUnitIndex(treeWithUnits, msgs), 0);
		assert.equal(atUnitEnd(treeWithUnits, msgs), false);
		const statuses = derivePlanStatusesLh(treeWithUnits, msgs);
		assert.equal(statuses.current, null);
		assert.deepEqual(statuses.visited, new Set());
		const viewStatuses = derivePlanStatuses(treeWithUnits, projectView(msgs));
		assert.equal(viewStatuses.current, null);
		assert.deepEqual(viewStatuses.visited, new Set());
	});

	// plan 024 part 1: derivePlanStatuses is unchanged when no pass divider part exists
	it("derivePlanStatuses unchanged without pass divider part", () => {
		const view = projectView([teachQuiz("a1", "c1", "n1"), teachQuiz("a2", "c2", "n2")]);
		const statuses = derivePlanStatuses(treeWithUnits, view);
		assert.equal(statuses.current, "n2");
		assert.deepEqual(statuses.visited, new Set(["n1"]));
	});

	// plan 024 part 1: derivePlanStatuses ignores tags before the newest pass divider part
	it("derivePlanStatuses ignores tags before newest pass divider part", () => {
		const viewReset = projectView([
			teachQuiz("a1", "c1", "n1"),
			teachQuiz("a2", "c2", "n2"),
			newPassStartMessage("detail", 100),
		]);
		const resetStatuses = derivePlanStatuses(treeWithUnits, viewReset);
		assert.equal(resetStatuses.current, null);
		assert.deepEqual(resetStatuses.visited, new Set());

		const viewAfter = projectView([
			teachQuiz("a1", "c1", "n1"),
			newPassStartMessage("detail", 100),
			teachQuiz("a3", "c3", "n3"),
		]);
		const afterStatuses = derivePlanStatuses(treeWithUnits, viewAfter);
		assert.equal(afterStatuses.current, "n3");
		assert.deepEqual(afterStatuses.visited, new Set());
	});
});
