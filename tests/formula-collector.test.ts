import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall, type FauxResponseStep, type ToolCall } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import type { CourseMaterial } from "../src/core/contracts/course.ts";
import type { PlanTree } from "../src/core/contracts/plan.ts";
import type { AnsweredExamQuestion } from "../src/core/formula-collect.ts";
import { createFormulaCollector } from "../src/agent/subagents/formula-collector.ts";
import { BACKGROUND_MODEL_ROLES, ROLE_SLOT } from "../src/core/settings.ts";
import { resolveModelSpec } from "../src/core/settings-resolution.ts";

function fauxEngine(steps: FauxResponseStep[]): PiEngine {
	const faux = createFauxCore({});
	faux.setResponses(steps);
	return { model: faux.getModel(), streamFn: faux.streamSimple };
}

function fixtureInput(abortSignal: AbortSignal) {
	const tree: PlanTree = {
		version: 1,
		nodes: [{ id: "n1", title: "Eigenvalues" }],
		edges: [],
		units: [{ id: "u1", title: "Linear Algebra", nodeIds: ["n1"] }],
	};
	const material: CourseMaterial = {
		files: [
			{ path: "/courses/RS_2526.pdf", addedAt: "2026-12-01T00:00:00.000Z", via: "learner", binding: true, status: "assigned", category: "exam" },
		],
		methods: [{ nodeId: "n1", path: "/courses/script.pdf", pages: "S. 1", method: "M" }],
		conflicts: [],
	};
	const questions: AnsweredExamQuestion[] = [
		{ key: "a1:c1", nodeId: "n1", taught: "RS_2526.pdf", question: "Q", solution: "S", answer: "A", reply: "R", at: 0 },
	];
	return { chatId: "chat-1", questions, tree, material, entries: [], abortSignal };
}

describe("createFormulaCollector", () => {
	// plan 049 part 2: no engine throws "No model is configured for collecting formulas."
	it("throws when no model engine is configured", async () => {
		const collect = createFormulaCollector({ engineFor: () => undefined });
		await assert.rejects(
			() => collect(fixtureInput(new AbortController().signal)),
			{ message: "No model is configured for collecting formulas." },
		);
	});

	// plan 049 part 2: an invalid submit followed by a valid one returns the valid one
	it("retries an invalid submit_formulas call and returns the subsequent valid submit", async () => {
		const invalid = {
			language: "en",
			results: [{ from: 1, result: "right" }],
			newEntries: [
				{
					nodeId: "unknown-node",
					title: "Bad",
					formulas: [],
					steps: ["Step"],
					example: { source: "06.02.2026", text: "ex" },
					route: null,
					exams: [{ exam: "06.02.2026", from: 1 }],
				},
			],
			newQuestions: [],
			seenAgain: [],
		};
		const valid = {
			language: "en",
			results: [{ from: 1, result: "right" }],
			newEntries: [
				{
					nodeId: "n1",
					title: "Good",
					formulas: ["$Ax=\\lambda x$"],
					steps: ["Solve $\\det(A-\\lambda I)=0$"],
					example: { source: "06.02.2026", text: "ex" },
					route: null,
					exams: [{ exam: "06.02.2026", from: 1 }],
				},
			],
			newQuestions: [],
			seenAgain: [],
		};

		const engine = fauxEngine([
			fauxAssistantMessage([fauxToolCall("submit_formulas", invalid as ToolCall["arguments"], { id: "s1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxToolCall("submit_formulas", valid as ToolCall["arguments"], { id: "s2" })], { stopReason: "toolUse" }),
		]);

		let usageCalls = 0;
		const collect = createFormulaCollector({ engineFor: () => engine });
		const res = await collect({
			...fixtureInput(new AbortController().signal),
			onUsage: () => {
				usageCalls++;
			},
		});
		assert.deepEqual(res.value, valid);
		assert.ok(usageCalls >= 1);
	});

	// plan 049 part 2: submit agent allows up to 4 turns (3 invalid retries + 4th valid submit)
	it("allows up to four turns when retrying invalid submit_formulas calls", async () => {
		const invalid = {
			language: "en",
			results: [{ from: 1, result: "right" }],
			newEntries: [
				{
					nodeId: "unknown-node",
					title: "Bad",
					formulas: [],
					steps: ["Step"],
					example: { source: "06.02.2026", text: "ex" },
					route: null,
					exams: [{ exam: "06.02.2026", from: 1 }],
				},
			],
			newQuestions: [],
			seenAgain: [],
		};
		const valid = {
			language: "en",
			results: [{ from: 1, result: "right" }],
			newEntries: [
				{
					nodeId: "n1",
					title: "Good on 4th turn",
					formulas: ["$Ax=\\lambda x$"],
					steps: ["Solve $\\det(A-\\lambda I)=0$"],
					example: { source: "06.02.2026", text: "ex" },
					route: null,
					exams: [{ exam: "06.02.2026", from: 1 }],
				},
			],
			newQuestions: [],
			seenAgain: [],
		};
		const engine = fauxEngine([
			fauxAssistantMessage([fauxToolCall("submit_formulas", invalid as ToolCall["arguments"], { id: "s1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxToolCall("submit_formulas", invalid as ToolCall["arguments"], { id: "s2" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxToolCall("submit_formulas", invalid as ToolCall["arguments"], { id: "s3" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxToolCall("submit_formulas", valid as ToolCall["arguments"], { id: "s4" })], { stopReason: "toolUse" }),
		]);

		const collect = createFormulaCollector({ engineFor: () => engine });
		const res = await collect(fixtureInput(new AbortController().signal));
		assert.deepEqual(res.value, valid);
	});

	// plan 049 part 2: returns prompt routes, validates seenAgain against input entries, and forwards model to onUsage
	it("returns prompt routes, validates seenAgain against input entries, and forwards model to onUsage", async () => {
		const valid = {
			language: "en",
			results: [{ from: 1, result: "right" }],
			newEntries: [
				{
					nodeId: "n1",
					title: "With route",
					formulas: ["$Ax=\\lambda x$"],
					steps: ["Follow route"],
					example: { source: "06.02.2026", text: "ex" },
					route: 1,
					exams: [{ exam: "06.02.2026", from: 1 }],
				},
			],
			newQuestions: [],
			seenAgain: [{ entryId: "f1", exam: "07.02.2026", from: 1 }],
		};
		const engine = fauxEngine([
			fauxAssistantMessage([fauxToolCall("submit_formulas", valid as ToolCall["arguments"], { id: "s1" })], { stopReason: "toolUse" }),
		]);

		const base = fixtureInput(new AbortController().signal);
		const material: CourseMaterial = {
			...base.material,
			files: [
				...base.material.files,
				{ path: "/courses/script.pdf", addedAt: "2026-12-01T00:00:00.000Z", via: "learner", binding: true, status: "assigned", category: "material" },
			],
		};
		const models: string[] = [];
		const collect = createFormulaCollector({ engineFor: () => engine });
		const res = await collect({
			...base,
			material,
			entries: [
				{
					id: "f1",
					nodeId: "n1",
					title: "Existing",
					formulas: [],
					steps: ["Step"],
					example: { source: "06.02.2026", text: "ex" },
					exams: ["06.02.2026"],
				},
			],
			onUsage: (_usage, model) => {
				models.push(model);
			},
		});
		assert.deepEqual(res.value, valid);
		assert.deepEqual(res.routes, material.methods);
		assert.ok(models.length >= 1);
		assert.ok(models.every((m) => m.length > 0 && m.includes(":")));
	});
});

describe("formulaCollector settings", () => {
	// plan 049 part 2: ROLE_SLOT gains formulaCollector: "strong", not in BACKGROUND_MODEL_ROLES
	it("resolveModelSpec('formulaCollector', ...) uses the strong slot and is excluded from BACKGROUND_MODEL_ROLES", () => {
		assert.equal(ROLE_SLOT.formulaCollector, "strong");
		assert.equal((BACKGROUND_MODEL_ROLES as readonly string[]).includes("formulaCollector"), false);
		const spec = resolveModelSpec("formulaCollector", undefined, {
			strong: { model: { provider: "openrouter", id: "strong-model" }, thinkingLevel: "high" },
			cheap: { model: { provider: "openrouter", id: "cheap-model" } },
		});
		assert.deepEqual(spec, { provider: "openrouter", id: "strong-model", thinkingLevel: "high" });
	});
});
