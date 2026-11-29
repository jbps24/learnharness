import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ToolResultMessage } from "@earendil-works/pi-ai";
import type { PlanTree } from "../src/core/contracts/plan.ts";
import { recordFacts } from "../src/core/lesson-record.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import { newPassStartMessage } from "../src/core/passes.ts";
import type { QuestionAnswerData } from "../src/core/question-core.ts";

const tree: PlanTree = {
	version: 1,
	nodes: [
		{ id: "n1", title: "Derivatives" },
		{ id: "n2", title: "Integrals" },
	],
	edges: [],
	units: [
		{ id: "u1", title: "Unit One", nodeIds: ["n1"] },
		{ id: "u2", title: "Unit Two", nodeIds: ["n2"] },
	],
};

const quizCall = (id: string, callId: string, nodeId: string): LhMessage =>
	({
		id,
		role: "assistant",
		content: [{ type: "toolCall", id: callId, name: "quiz", arguments: { nodeId, type: "check", question: "What is d/dx x^2?" } }],
		stopReason: "toolUse",
		timestamp: 1,
	}) as never;

const quizResult = (id: string, toolCallId: string, correct: boolean): LhMessage & ToolResultMessage =>
	({
		id,
		role: "toolResult",
		toolCallId,
		toolName: "quiz",
		content: [{ type: "text", text: "answered" }],
		details: {
			kind: "quiz",
			questionText: "What is d/dx x^2?",
			dontKnow: false,
			answers: [{ label: correct ? "2x" : "x", value: correct ? "2x" : "x", index: 1 }],
			correct,
			answeredAt: "2026-11-27T00:00:00.000Z",
		} satisfies QuestionAnswerData as unknown as ToolResultMessage["details"],
		isError: false,
		timestamp: 2,
	}) as never;

describe("passes recordFacts", () => {
	// plan 024 part 1: recordFacts omits the Pass line when no pass-start marker exists
	it("recordFacts omits Pass line when no pass-start exists", () => {
		const msgs = [quizCall("a1", "c1", "n1"), quizResult("r1", "c1", true)];
		const facts = recordFacts(tree, msgs, [], "u1");
		assert.equal(facts.includes("Pass:"), false);
	});

	// plan 024 part 1: recordFacts includes "Pass: Overview pass" when the current pass is overview
	it("recordFacts includes Pass: Overview pass in overview pass", () => {
		const msgs = [newPassStartMessage("overview", 100), quizCall("a1", "c1", "n1"), quizResult("r1", "c1", true)];
		const facts = recordFacts(tree, msgs, [], "u1");
		assert.ok(facts.includes("Pass: Overview pass"));
	});

	// plan 024 part 1: recordFacts includes "Pass: Detail pass" when the current pass is detail
	it("recordFacts includes Pass: Detail pass in detail pass", () => {
		const msgs = [
			newPassStartMessage("overview", 100),
			newPassStartMessage("detail", 200),
			quizCall("a1", "c1", "n1"),
			quizResult("r1", "c1", true),
		];
		const facts = recordFacts(tree, msgs, [], "u1");
		assert.ok(facts.includes("Pass: Detail pass"));
	});

	// plan 024 part 1: recordFacts prefixes check lines from an earlier pass with "overview ·"
	it("recordFacts prefixes earlier-pass check lines with overview ·", () => {
		const msgs = [
			newPassStartMessage("overview", 100),
			quizCall("a1", "c1", "n1"),
			quizResult("r1", "c1", false),
			newPassStartMessage("detail", 200),
		];
		const facts = recordFacts(tree, msgs, [], "u1");
		assert.ok(facts.includes("    · overview · check — "));
	});

	// plan 024 part 1: recordFacts does not prefix check lines from the current pass with "overview ·"
	it("recordFacts does not prefix current-pass check lines with overview ·", () => {
		const msgs = [
			newPassStartMessage("overview", 100),
			quizCall("a1", "c1", "n1"),
			quizResult("r1", "c1", false),
			newPassStartMessage("detail", 200),
			quizCall("a2", "c2", "n2"),
			quizResult("r2", "c2", true),
		];
		const facts = recordFacts(tree, msgs, ["u1"], "u2");
		const lines = facts.split("\n");
		const n1Check = lines.find((l) => l.includes("overview · check —"));
		const n2Check = lines.find((l) => l.includes("· check —") && !l.includes("overview ·"));
		assert.ok(n1Check, "expected earlier-pass check line to have overview · prefix");
		assert.ok(n2Check, "expected current-pass check line not to have overview · prefix");
	});
});
