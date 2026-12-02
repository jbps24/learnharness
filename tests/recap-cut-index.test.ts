import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PlanTree } from "../src/core/contracts/plan.ts";
import type { LhMarkerMessage, LhMessage } from "../src/core/index.ts";
import { newPassStartMessage } from "../src/core/passes.ts";
import { recapCutDue, recapCutIndex } from "../src/core/units.ts";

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

function makeNoUnitsTree(): PlanTree {
	return {
		nodes: [
			{ id: "n1", title: "Node 1" },
			{ id: "n2", title: "Node 2" },
		],
		edges: [{ from: "n1", to: "n2" }],
		version: 1,
	};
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

describe("recapCutIndex & recapCutDue", () => {
	// plan 033 part 1: record currentUnitId u8, then tags u3 u3 u4 u4 u5 u6 u6 -> index of the first u6
	it("returns the index of the newest qualifying run's first tag and catches up earlier moves", () => {
		const tree = makeUnitsTree(8);
		const messages: LhMessage[] = [
			userMsg("m0"),
			teachQuizMsg("m1", "n8"),
			lessonRecordMarker("lr1", "m1", ["u1", "u2", "u3", "u4", "u5", "u6", "u7"], "u8"),
			teachQuizMsg("m3", "n3"),
			teachQuizMsg("m4", "n3"),
			teachQuizMsg("m5", "n4"),
			teachQuizMsg("m6", "n4"),
			teachQuizMsg("m7", "n5"),
			teachQuizMsg("m8", "n6"),
			teachQuizMsg("m9", "n6"),
		];
		assert.equal(recapCutIndex(tree, messages), 8);
		assert.equal(recapCutDue(tree, messages), true);
	});

	// plan 033 part 1: record u6, tags u6 u4 u6 u6 -> -1 (single hop)
	it("returns -1 for a single hop into another unit followed by a return", () => {
		const tree = makeUnitsTree(8);
		const messages: LhMessage[] = [
			userMsg("m0"),
			teachQuizMsg("m1", "n6"),
			lessonRecordMarker("lr1", "m1", ["u1", "u2", "u3", "u4", "u5"], "u6"),
			teachQuizMsg("m3", "n6"),
			teachQuizMsg("m4", "n4"),
			teachQuizMsg("m5", "n6"),
			teachQuizMsg("m6", "n6"),
		];
		assert.equal(recapCutIndex(tree, messages), -1);
		assert.equal(recapCutDue(tree, messages), false);
	});

	// plan 033 part 1: record u6, tags u6 u4 u4 -> index of the first u4
	it("returns the index of the first tag when two consecutive tags land in a different unit", () => {
		const tree = makeUnitsTree(8);
		const messages: LhMessage[] = [
			userMsg("m0"),
			teachQuizMsg("m1", "n6"),
			lessonRecordMarker("lr1", "m1", ["u1", "u2", "u3", "u4", "u5"], "u6"),
			teachQuizMsg("m3", "n6"),
			teachQuizMsg("m4", "n4"),
			teachQuizMsg("m5", "n4"),
		];
		assert.equal(recapCutIndex(tree, messages), 4);
		assert.equal(recapCutDue(tree, messages), true);
	});

	// plan 033 part 1: record u6, tags u6 u6 -> -1
	it("returns -1 when consecutive tags stay in the record's currentUnitId", () => {
		const tree = makeUnitsTree(8);
		const messages: LhMessage[] = [
			userMsg("m0"),
			teachQuizMsg("m1", "n6"),
			lessonRecordMarker("lr1", "m1", ["u1", "u2", "u3", "u4", "u5"], "u6"),
			teachQuizMsg("m3", "n6"),
			teachQuizMsg("m4", "n6"),
		];
		assert.equal(recapCutIndex(tree, messages), -1);
		assert.equal(recapCutDue(tree, messages), false);
	});

	// plan 033 part 1: with no record, qualifying run differs from the unit of the pass's first run
	it("compares against the pass's first run when there is no lesson record", () => {
		const tree = makeUnitsTree(4);
		const messages: LhMessage[] = [
			teachQuizMsg("m0", "n1"),
			teachQuizMsg("m1", "n1"),
			teachQuizMsg("m2", "n2"),
			teachQuizMsg("m3", "n2"),
		];
		assert.equal(recapCutIndex(tree, messages), 2);
		assert.equal(recapCutDue(tree, messages), true);
	});

	// plan 033 part 1: with no record and only the pass's first run -> -1
	it("returns -1 when there is no lesson record and only the first run", () => {
		const tree = makeUnitsTree(4);
		const messages: LhMessage[] = [
			teachQuizMsg("m0", "n1"),
			teachQuizMsg("m1", "n1"),
		];
		assert.equal(recapCutIndex(tree, messages), -1);
		assert.equal(recapCutDue(tree, messages), false);
	});

	// plan 033 part 1: a qualifying run's first tag must lie after the newest lesson record's firstKeptMessageId
	it("requires the qualifying run's first tag to lie strictly after firstKeptMessageId", () => {
		const tree = makeUnitsTree(8);
		const messages: LhMessage[] = [
			userMsg("m0"),
			teachQuizMsg("m1", "n4"),
			lessonRecordMarker("lr1", "m1", ["u1", "u2", "u3", "u4", "u5"], "u6"),
			teachQuizMsg("m3", "n4"),
		];
		assert.equal(recapCutIndex(tree, messages), -1);
		assert.equal(recapCutDue(tree, messages), false);
	});

	// plan 033 part 1: recapCutDue is only true when currentPass(messages) !== "overview"
	it("is not due during the overview pass", () => {
		const tree = makeUnitsTree(4);
		const messages: LhMessage[] = [
			newPassStartMessage("overview"),
			teachQuizMsg("m1", "n1"),
			teachQuizMsg("m2", "n1"),
			teachQuizMsg("m3", "n2"),
			teachQuizMsg("m4", "n2"),
		];
		assert.equal(recapCutDue(tree, messages), false);
	});

	// plan 033 part 1: no units -> -1
	it("returns -1 and is not due when the tree has no units", () => {
		const tree = makeNoUnitsTree();
		const messages: LhMessage[] = [
			teachQuizMsg("m0", "n1"),
			teachQuizMsg("m1", "n1"),
			teachQuizMsg("m2", "n2"),
			teachQuizMsg("m3", "n2"),
		];
		assert.equal(recapCutIndex(tree, messages), -1);
		assert.equal(recapCutDue(tree, messages), false);
	});

	// plan 033 part 1: tags whose node is not in the tree are ignored
	it("ignores teach tags whose node is not in the tree", () => {
		const tree = makeUnitsTree(8);
		const onlyUnknown: LhMessage[] = [
			userMsg("m0"),
			teachQuizMsg("m1", "n6"),
			lessonRecordMarker("lr1", "m1", ["u1", "u2", "u3", "u4", "u5"], "u6"),
			teachQuizMsg("m3", "missing-node"),
			teachQuizMsg("m4", "missing-node"),
		];
		assert.equal(recapCutIndex(tree, onlyUnknown), -1);

		const interleavedUnknown: LhMessage[] = [
			userMsg("m0"),
			teachQuizMsg("m1", "n6"),
			lessonRecordMarker("lr1", "m1", ["u1", "u2", "u3", "u4", "u5"], "u6"),
			teachQuizMsg("m3", "n4"),
			teachQuizMsg("m4", "missing-node"),
			teachQuizMsg("m5", "n4"),
		];
		assert.equal(recapCutIndex(tree, interleavedUnknown), 3);
	});

	// plan 033 part 1: a pass-start resets the scope
	it("resets scope at a pass-start and returns the index in the full transcript", () => {
		const tree = makeUnitsTree(8);
		const resetOnlyFirstRun: LhMessage[] = [
			userMsg("m0"),
			teachQuizMsg("m1", "n8"),
			lessonRecordMarker("lr1", "m1", ["u1", "u2", "u3", "u4", "u5", "u6", "u7"], "u8"),
			newPassStartMessage("detail"),
			teachQuizMsg("m4", "n1"),
			teachQuizMsg("m5", "n1"),
		];
		assert.equal(recapCutIndex(tree, resetOnlyFirstRun), -1);

		const withNewRunInPass: LhMessage[] = [
			userMsg("m0"),
			teachQuizMsg("m1", "n8"),
			newPassStartMessage("detail"),
			teachQuizMsg("m3", "n1"),
			teachQuizMsg("m4", "n1"),
			teachQuizMsg("m5", "n2"),
			teachQuizMsg("m6", "n2"),
		];
		assert.equal(recapCutIndex(tree, withNewRunInPass), 5);
		assert.equal(recapCutDue(tree, withNewRunInPass), true);
	});

	// plan 033 part 1: empty transcript -> -1 and not due
	it("returns -1 and is not due on an empty transcript", () => {
		const tree = makeUnitsTree(4);
		assert.equal(recapCutIndex(tree, []), -1);
		assert.equal(recapCutDue(tree, []), false);
	});
});
