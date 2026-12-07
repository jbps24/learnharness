import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { newAnswerResult, type LhMessage } from "../src/core/native-messages.ts";
import type { CourseMaterial, JobRecord, ChatRecord, NodeMethod } from "../src/core/contracts.ts";
import type { PlanTree } from "../src/core/contracts/plan.ts";
import type { FormulaEntry, FormulaSheet } from "../src/core/contracts/formula-sheet.ts";
import type { ChatStore, CreateJobInit, JobPatch, JobStore } from "../src/core/ports.ts";
import {
	answeredExamQuestions,
	applyFormulaSubmit,
	buildFormulaPrompt,
	formulaSubmitProblem,
	type AnsweredExamQuestion,
	type FormulaSubmit,
} from "../src/core/formula-collect.ts";
import { readFormulaFile, writeFormulaFile } from "../src/server/formula-file.ts";
import { createFormulaSheetQueue } from "../src/server/formula-sheet-queue.ts";

function baseTree(): PlanTree {
	return {
		version: 1,
		nodes: [
			{ id: "n1", title: "Eigenvalues" },
			{ id: "n2", title: "Integration" },
		],
		edges: [],
		units: [
			{ id: "u1", title: "Linear Algebra", nodeIds: ["n1"] },
			{ id: "u2", title: "Calculus", nodeIds: ["n2"] },
		],
	};
}

function baseMaterial(overrides: Partial<CourseMaterial> = {}): CourseMaterial {
	return {
		files: [
			{
				path: "/courses/RS_2526.pdf",
				addedAt: "2026-12-01T00:00:00.000Z",
				via: "learner",
				binding: true,
				status: "assigned",
				category: "exam",
			},
			{
				path: "/courses/script.pdf",
				addedAt: "2026-12-01T00:00:00.000Z",
				via: "learner",
				binding: true,
				status: "assigned",
				category: "material",
			},
		],
		methods: [],
		conflicts: [],
		...overrides,
	};
}

function makeQuestion(key: string, at: number, nodeId = "n1"): AnsweredExamQuestion {
	return {
		key,
		at,
		nodeId,
		taught: "From RS_2526.pdf",
		question: `Question ${key}`,
		solution: `Solution ${key}`,
		answer: `Answer ${key}`,
		reply: `Reply ${key}`,
	};
}

function makeSheet(entries: FormulaEntry[] = [], overrides: Partial<FormulaSheet> = {}): FormulaSheet {
	return {
		path: "/tmp/formulas.md",
		enabled: true,
		language: "en",
		started: false,
		nextId: 1,
		handled: [],
		entries,
		...overrides,
	};
}

function recipeEntry(id: string, nodeId = "n1", overrides: Partial<FormulaEntry> = {}): FormulaEntry {
	return {
		id,
		nodeId,
		title: `Recipe ${id}`,
		formulas: [`$f_{${id}}$`],
		steps: [`Step ${id}`],
		example: { source: "06.02.2026 A1", text: `Example ${id}` },
		exams: ["06.02.2026 A1"],
		...overrides,
	};
}

function questionEntry(id: string, nodeId = "n1", overrides: Partial<FormulaEntry> = {}): FormulaEntry {
	return {
		id,
		nodeId,
		kind: "question",
		title: "",
		formulas: [],
		steps: [],
		example: { source: "", text: "" },
		question: `What is ${id}?`,
		answer: `Answer for ${id}.`,
		exams: ["06.02.2026 A2"],
		...overrides,
	};
}

describe("answeredExamQuestions at timestamp", () => {
	// plan 051 part 2: AnsweredExamQuestion gains at, the timestamp of the question's tool result message
	it("sets at to the timestamp of the question's toolResult message", () => {
		const ask = {
			id: "a1",
			role: "assistant",
			timestamp: 1000,
			content: [
				{ type: "text", text: "From RS_2526.pdf:" },
				{ type: "toolCall", id: "c1", name: "explain", arguments: { nodeId: "n1", question: "Define rank", correctAnswer: "dim(im(A))" } },
			],
			stopReason: "toolUse",
		} as unknown as LhMessage;
		const res = {
			...newAnswerResult("c1", "explain", {
				kind: "explain",
				questionText: "Define rank",
				dontKnow: false,
				answers: [],
				text: "dim(im(A))",
				answeredAt: "2026-12-07T00:00:00.000Z",
			}),
			id: "r1",
			timestamp: 2500,
		} as LhMessage;
		const reply = {
			id: "a2",
			role: "assistant",
			timestamp: 3000,
			content: [{ type: "text", text: "Correct." }],
			stopReason: "stop",
		} as unknown as LhMessage;

		const out = answeredExamQuestions([ask, res, reply], baseMaterial());
		assert.equal(out.length, 1);
		assert.equal(out[0]!.at, 2500);
	});
});

describe("buildFormulaPrompt with questions, variants, and frozen marks", () => {
	// plan 051 part 2: prompt shows full content for the questions' topics and only title/question and references for others, plus locked/removed
	it("shows full content with variants for questions' topics, summary only for other topics, and locked/removed markers", () => {
		const entries: FormulaEntry[] = [
			recipeEntry("f1", "n1", {
				title: "N1 Recipe",
				formulas: ["$N1_FORMULA$"],
				steps: ["N1_STEP"],
				example: { source: "06.02.2026 A1", text: "N1_EXAMPLE" },
				exams: ["06.02.2026 A1"],
				variants: [{ text: "N1_VARIANT", exam: "07.02.2026 A1" }],
				frozen: "edited",
			}),
			questionEntry("f2", "n1", {
				question: "N1 Question?",
				answer: "N1_ANSWER",
				exams: ["06.02.2026 A2"],
				variants: [{ text: "N1_Q_VARIANT", exam: "07.02.2026 A2" }],
				frozen: "deleted",
			}),
			recipeEntry("f3", "n2", {
				title: "N2 Recipe",
				formulas: ["$N2_FORMULA$"],
				steps: ["N2_STEP"],
				example: { source: "06.02.2026 B1", text: "N2_EXAMPLE" },
				exams: ["06.02.2026 B1"],
				variants: [{ text: "N2_VARIANT", exam: "07.02.2026 B1" }],
			}),
			questionEntry("f4", "n2", {
				question: "N2 Question?",
				answer: "N2_ANSWER",
				exams: ["06.02.2026 B2"],
				variants: [{ text: "N2_Q_VARIANT", exam: "07.02.2026 B2" }],
			}),
		];

		const { prompt } = buildFormulaPrompt({
			questions: [makeQuestion("a1:c1", 100, "n1")],
			tree: baseTree(),
			material: baseMaterial(),
			entries,
		});

		// Questions' topic (n1): full content + variants + locked/removed
		assert.ok(prompt.includes("N1 Recipe"));
		assert.ok(prompt.includes("N1_FORMULA"));
		assert.ok(prompt.includes("N1_STEP"));
		assert.ok(prompt.includes("N1_EXAMPLE"));
		assert.ok(prompt.includes("N1_VARIANT"));
		assert.ok(prompt.includes("07.02.2026 A1"));
		assert.ok(prompt.includes("N1 Question?"));
		assert.ok(prompt.includes("N1_ANSWER"));
		assert.ok(prompt.includes("N1_Q_VARIANT"));
		assert.ok(prompt.includes("locked"));
		assert.ok(prompt.includes("removed"));

		// Other topic (n2): title/question and exam references only, no full content
		assert.ok(prompt.includes("N2 Recipe"));
		assert.ok(prompt.includes("06.02.2026 B1"));
		assert.ok(prompt.includes("N2 Question?"));
		assert.ok(prompt.includes("06.02.2026 B2"));
		assert.ok(!prompt.includes("N2_FORMULA"));
		assert.ok(!prompt.includes("N2_STEP"));
		assert.ok(!prompt.includes("N2_EXAMPLE"));
		assert.ok(!prompt.includes("N2_VARIANT"));
		assert.ok(!prompt.includes("N2_ANSWER"));
		assert.ok(!prompt.includes("N2_Q_VARIANT"));
	});

	// plan 051 part 2: edited entries are labeled locked and deleted entries are labeled removed
	it("labels edited entries as locked and deleted entries as removed on their own lines", () => {
		const entries: FormulaEntry[] = [
			recipeEntry("f1", "n1", { title: "Edited Entry", frozen: "edited" }),
			questionEntry("f2", "n1", { question: "Deleted Entry?", frozen: "deleted" }),
		];
		const { prompt } = buildFormulaPrompt({
			questions: [makeQuestion("a1:c1", 100, "n1")],
			tree: baseTree(),
			material: baseMaterial(),
			entries,
		});
		const lines = prompt.split("\n");
		const editedLine = lines.find((l) => l.includes("f1") && l.includes("Edited Entry"));
		const deletedLine = lines.find((l) => l.includes("f2") && l.includes("Deleted Entry?"));
		assert.ok(editedLine?.includes("(recipe locked)"));
		assert.ok(!editedLine?.includes("removed"));
		assert.ok(deletedLine?.includes("(question removed)"));
		assert.ok(!deletedLine?.includes("locked"));
	});
});

describe("formulaSubmitProblem plan 051 validation", () => {
	const routes: NodeMethod[] = [{ nodeId: "n1", path: "/courses/script.pdf", pages: "p. 1", method: "M" }];
	const entries: FormulaEntry[] = [
		recipeEntry("f1", "n1"),
		recipeEntry("f_locked", "n1", { frozen: "edited" }),
		questionEntry("f_removed", "n1", { frozen: "deleted" }),
	];
	const twoQuestions: AnsweredExamQuestion[] = [makeQuestion("a1:c1", 100, "n1"), makeQuestion("a2:c2", 200, "n1")];
	const ctx = { tree: baseTree(), routes, entries, questions: twoQuestions };

	function validSubmit(): FormulaSubmit {
		return {
			language: "en",
			results: [
				{ from: 1, result: "right" },
				{ from: 2, result: "wrong" },
			],
			newEntries: [],
			newQuestions: [
				{
					nodeId: "n1",
					question: "What is an eigenvalue?",
					answer: "A scalar $\\lambda$ with $Ax = \\lambda x$ for $x \\neq 0$.",
					route: 1,
					exams: [{ exam: "06.02.2026 A3", from: 2 }],
				},
			],
			seenAgain: [{ entryId: "f1", exam: "07.02.2026 A1", from: 1, variant: "Also check multiplicity." }],
		};
	}

	// plan 051 part 2: valid submit with newQuestions, results, and variant (including boundary lengths) returns null
	it("accepts valid newQuestions, results, and variants at exact length bounds", () => {
		assert.equal(formulaSubmitProblem(validSubmit(), ctx), null);

		const minBounds = validSubmit();
		minBounds.newQuestions[0]!.question = "q";
		minBounds.newQuestions[0]!.answer = "a";
		minBounds.newQuestions[0]!.route = null;
		minBounds.seenAgain[0]!.variant = "v";
		assert.equal(formulaSubmitProblem(minBounds, ctx), null);

		const maxBounds = validSubmit();
		maxBounds.newQuestions[0]!.question = "q".repeat(600);
		maxBounds.newQuestions[0]!.answer = "a".repeat(900);
		maxBounds.seenAgain[0]!.variant = "v".repeat(500);
		assert.equal(formulaSubmitProblem(maxBounds, ctx), null);
	});

	// plan 051 part 2: exactly one result per given question; every from is a given number
	it("rejects missing, extra, duplicate, or out-of-range results", () => {
		const missing = validSubmit();
		missing.results = [{ from: 1, result: "right" }];
		assert.equal(typeof formulaSubmitProblem(missing, ctx), "string");

		const extra = validSubmit();
		extra.results.push({ from: 2, result: "unclear" });
		assert.equal(typeof formulaSubmitProblem(extra, ctx), "string");

		const duplicate = validSubmit();
		duplicate.results = [
			{ from: 1, result: "right" },
			{ from: 1, result: "wrong" },
		];
		assert.equal(typeof formulaSubmitProblem(duplicate, ctx), "string");

		for (const badFrom of [0, -1, 1.5, 3]) {
			const bad = validSubmit();
			bad.results = [
				{ from: 1, result: "right" },
				{ from: badFrom, result: "wrong" },
			];
			assert.equal(typeof formulaSubmitProblem(bad, ctx), "string");
		}

		assert.equal(
			formulaSubmitProblem(
				{ language: "en", results: [], newEntries: [], newQuestions: [], seenAgain: [] },
				{ ...ctx, questions: [] },
			),
			null,
		);
		assert.equal(
			typeof formulaSubmitProblem(
				{ language: "en", results: [{ from: 1, result: "right" }], newEntries: [], newQuestions: [], seenAgain: [] },
				{ ...ctx, questions: [] },
			),
			"string",
		);
	});

	// plan 051 part 2: every from in newEntries, newQuestions, and seenAgain must be a given number
	it("rejects out-of-range from in newEntries, newQuestions, and seenAgain", () => {
		for (const badFrom of [0, 3, 1.5]) {
			const badEntry: FormulaSubmit = {
				language: "en",
				results: [
					{ from: 1, result: "right" },
					{ from: 2, result: "right" },
				],
				newEntries: [
					{
						nodeId: "n1",
						title: "T",
						formulas: [],
						steps: ["S"],
						example: { source: "06.02.2026", text: "E" },
						route: null,
						exams: [{ exam: "06.02.2026", from: badFrom }],
					},
				],
				newQuestions: [],
				seenAgain: [],
			};
			assert.equal(typeof formulaSubmitProblem(badEntry, ctx), "string");

			const badQ = validSubmit();
			badQ.newQuestions[0]!.exams[0]!.from = badFrom;
			assert.equal(typeof formulaSubmitProblem(badQ, ctx), "string");

			const badSeen = validSubmit();
			badSeen.seenAgain[0]!.from = badFrom;
			assert.equal(typeof formulaSubmitProblem(badSeen, ctx), "string");
		}
	});

	// plan 051 part 2: question 1-600, answer 1-900, nodeId/route/exam/comment rules same as recipes
	it("rejects invalid question/answer lengths, bad nodeId/route/exams, and HTML comments in newQuestions", () => {
		const emptyQ = validSubmit();
		emptyQ.newQuestions[0]!.question = "";
		assert.equal(typeof formulaSubmitProblem(emptyQ, ctx), "string");

		const longQ = validSubmit();
		longQ.newQuestions[0]!.question = "q".repeat(601);
		assert.equal(typeof formulaSubmitProblem(longQ, ctx), "string");

		const emptyA = validSubmit();
		emptyA.newQuestions[0]!.answer = "";
		assert.equal(typeof formulaSubmitProblem(emptyA, ctx), "string");

		const longA = validSubmit();
		longA.newQuestions[0]!.answer = "a".repeat(901);
		assert.equal(typeof formulaSubmitProblem(longA, ctx), "string");

		const badNode = validSubmit();
		badNode.newQuestions[0]!.nodeId = "missing";
		assert.equal(typeof formulaSubmitProblem(badNode, ctx), "string");

		const badRouteRange = validSubmit();
		badRouteRange.newQuestions[0]!.route = 2;
		assert.equal(typeof formulaSubmitProblem(badRouteRange, ctx), "string");

		const badRouteTopic = validSubmit();
		badRouteTopic.newQuestions[0]!.nodeId = "n2";
		badRouteTopic.newQuestions[0]!.route = 1;
		assert.equal(typeof formulaSubmitProblem(badRouteTopic, ctx), "string");

		const noExams = validSubmit();
		noExams.newQuestions[0]!.exams = [];
		assert.equal(typeof formulaSubmitProblem(noExams, ctx), "string");

		const emptyExam = validSubmit();
		emptyExam.newQuestions[0]!.exams = [{ exam: "", from: 1 }];
		assert.equal(typeof formulaSubmitProblem(emptyExam, ctx), "string");

		const longExam = validSubmit();
		longExam.newQuestions[0]!.exams = [{ exam: "x".repeat(81), from: 1 }];
		assert.equal(typeof formulaSubmitProblem(longExam, ctx), "string");

		const commentQ = validSubmit();
		commentQ.newQuestions[0]!.question = "Q <!-- hidden -->";
		assert.equal(typeof formulaSubmitProblem(commentQ, ctx), "string");

		const commentA = validSubmit();
		commentA.newQuestions[0]!.answer = "A -->";
		assert.equal(typeof formulaSubmitProblem(commentA, ctx), "string");

		const commentExam = validSubmit();
		commentExam.newQuestions[0]!.exams[0]!.exam = "06.02.2026 <!--";
		assert.equal(typeof formulaSubmitProblem(commentExam, ctx), "string");
	});

	// plan 051 part 2: variant 1-500, no HTML comments, no variant on locked or removed entry
	it("rejects out-of-bounds variant, HTML comments in variant, and variant on locked or removed entries", () => {
		const emptyVariant = validSubmit();
		emptyVariant.seenAgain[0]!.variant = "";
		assert.equal(typeof formulaSubmitProblem(emptyVariant, ctx), "string");

		const longVariant = validSubmit();
		longVariant.seenAgain[0]!.variant = "v".repeat(501);
		assert.equal(typeof formulaSubmitProblem(longVariant, ctx), "string");

		const commentVariant = validSubmit();
		commentVariant.seenAgain[0]!.variant = "Use <!-- note";
		assert.equal(typeof formulaSubmitProblem(commentVariant, ctx), "string");

		const lockedVariant = validSubmit();
		lockedVariant.seenAgain = [{ entryId: "f_locked", exam: "07.02.2026 A1", from: 1, variant: "Extra step" }];
		assert.equal(typeof formulaSubmitProblem(lockedVariant, ctx), "string");

		const removedVariant = validSubmit();
		removedVariant.seenAgain = [{ entryId: "f_removed", exam: "07.02.2026 A1", from: 1, variant: "Extra step" }];
		assert.equal(typeof formulaSubmitProblem(removedVariant, ctx), "string");

		const lockedNoVariant = validSubmit();
		lockedNoVariant.seenAgain = [{ entryId: "f_locked", exam: "07.02.2026 A1", from: 1 }];
		assert.equal(formulaSubmitProblem(lockedNoVariant, ctx), null);

		const removedNoVariant = validSubmit();
		removedNoVariant.seenAgain = [{ entryId: "f_removed", exam: "07.02.2026 A1", from: 1 }];
		assert.equal(formulaSubmitProblem(removedNoVariant, ctx), null);
	});
});

describe("applyFormulaSubmit questions, variants, and marks", () => {
	const routes: NodeMethod[] = [{ nodeId: "n1", path: "/courses/Linear Algebra.pdf", pages: "p. 10-12", method: "M" }];

	// plan 051 part 2: a question entry takes its source from the route; a wrong answer still stores the submitted solution
	it("creates question entries with course from route and stores the submitted solution even when wrong", () => {
		const sheet = makeSheet([], { nextId: 3 });
		const submit: FormulaSubmit = {
			language: "en",
			results: [
				{ from: 1, result: "wrong" },
				{ from: 2, result: "wrong" },
			],
			newEntries: [
				{
					nodeId: "n1",
					title: "Determinant",
					formulas: ["$\\det(A)$"],
					steps: ["Expand by row 1"],
					example: { source: "06.02.2026 A1", text: "det = 5" },
					route: 1,
					exams: [{ exam: "06.02.2026 A1", from: 1 }],
				},
			],
			newQuestions: [
				{
					nodeId: "n1",
					question: "Define regularity.",
					answer: "A square matrix is regular iff its determinant is nonzero.",
					route: 1,
					exams: [{ exam: "06.02.2026 A2", from: 2 }],
				},
			],
			seenAgain: [],
		};

		const next = applyFormulaSubmit(sheet, submit, routes, [makeQuestion("a1:c1", 100), makeQuestion("a2:c2", 200)]);
		assert.equal(next.nextId, 5);
		assert.equal(next.entries.length, 2);

		const recipe = next.entries[0]!;
		assert.equal(recipe.id, "f3");
		assert.equal(recipe.title, "Determinant");
		assert.equal(recipe.mark, "open");
		assert.equal(recipe.markedAt, 100);

		const qEntry = next.entries[1]!;
		assert.equal(qEntry.id, "f4");
		assert.equal(qEntry.kind, "question");
		assert.equal(qEntry.question, "Define regularity.");
		assert.equal(qEntry.answer, "A square matrix is regular iff its determinant is nonzero.");
		assert.deepEqual(qEntry.course, { file: "Linear Algebra.pdf", pages: "p. 10-12" });
		assert.deepEqual(qEntry.exams, ["06.02.2026 A2"]);
		assert.equal(qEntry.mark, "open");
		assert.equal(qEntry.markedAt, 200);
	});

	// plan 051 part 2: seenAgain with a variant extends the one entry and adds the exam, without a variant only the exam; same variant text is not added twice
	it("extends an entry on seenAgain with variant, adds only exam without variant, and deduplicates variant text", () => {
		const sheet = makeSheet([
			recipeEntry("f1", "n1", { exams: ["06.02.2026 A1"] }),
			questionEntry("f2", "n1", { exams: ["06.02.2026 A2"], variants: [{ text: "Same twist", exam: "06.02.2026 A2" }] }),
		]);
		const submit: FormulaSubmit = {
			language: "en",
			results: [
				{ from: 1, result: "right" },
				{ from: 2, result: "right" },
				{ from: 3, result: "right" },
			],
			newEntries: [],
			newQuestions: [],
			seenAgain: [
				{ entryId: "f1", exam: "07.02.2026 A1", from: 1, variant: "Special case lambda=0." },
				{ entryId: "f2", exam: "07.02.2026 A2", from: 2 },
				{ entryId: "f2", exam: "08.02.2026 A2", from: 3, variant: "Same twist" },
			],
		};

		const next = applyFormulaSubmit(sheet, submit, routes, [
			makeQuestion("a1:c1", 100),
			makeQuestion("a2:c2", 200),
			makeQuestion("a3:c3", 300),
		]);
		assert.equal(next.entries.length, 2);
		assert.deepEqual(next.entries[0]!.exams, ["06.02.2026 A1", "07.02.2026 A1"]);
		assert.deepEqual(next.entries[0]!.variants, [{ text: "Special case lambda=0.", exam: "07.02.2026 A1" }]);
		assert.deepEqual(next.entries[1]!.exams, ["06.02.2026 A2", "07.02.2026 A2", "08.02.2026 A2"]);
		assert.deepEqual(next.entries[1]!.variants, [{ text: "Same twist", exam: "06.02.2026 A2" }]);
	});

	// plan 051 part 2: a 12th variant is appended and the first 11, the answer and the steps stay unchanged
	it("appends a 12th variant while keeping the first 11, the answer, and the steps unchanged", () => {
		const eleven = Array.from({ length: 11 }, (_, i) => ({ text: `Variant ${i + 1}`, exam: `Exam ${i + 1}` }));
		const qEntry = questionEntry("f1", "n1", { answer: "Original answer.", variants: eleven });
		const rEntry = recipeEntry("f2", "n1", { steps: ["Step 1", "Step 2"], variants: eleven });
		const qs = [makeQuestion("a1:c1", 100), makeQuestion("a2:c2", 200)];
		const submit: FormulaSubmit = {
			language: "en",
			results: [
				{ from: 1, result: "right" },
				{ from: 2, result: "right" },
			],
			newEntries: [],
			newQuestions: [],
			seenAgain: [
				{ entryId: "f1", exam: "Exam 12", from: 1, variant: "Variant 12" },
				{ entryId: "f2", exam: "Exam 12", from: 2, variant: "Variant 12" },
			],
		};

		assert.equal(formulaSubmitProblem(submit, { tree: baseTree(), routes, entries: [qEntry, rEntry], questions: qs }), null);
		const next = applyFormulaSubmit(makeSheet([qEntry, rEntry]), submit, routes, qs);
		assert.equal(next.entries[0]!.variants!.length, 12);
		assert.deepEqual(next.entries[0]!.variants!.slice(0, 11), eleven);
		assert.deepEqual(next.entries[0]!.variants![11], { text: "Variant 12", exam: "Exam 12" });
		assert.equal(next.entries[0]!.answer, "Original answer.");

		assert.equal(next.entries[1]!.variants!.length, 12);
		assert.deepEqual(next.entries[1]!.variants!.slice(0, 11), eleven);
		assert.deepEqual(next.entries[1]!.variants![11], { text: "Variant 12", exam: "Exam 12" });
		assert.deepEqual(next.entries[1]!.steps, ["Step 1", "Step 2"]);
	});

	// plan 051 part 2: each mark transition, including later -> wrong -> open, and unclear leaves mark and markedAt unchanged
	it("applies every mark transition including later -> wrong -> open and leaves unclear unchanged", () => {
		const initial = makeSheet([
			questionEntry("f_unmarked", "n1"),
			questionEntry("f_open", "n1", { mark: "open", markedAt: 50 }),
			questionEntry("f_later", "n1", { mark: "later", markedAt: 50 }),
			questionEntry("f_unclear", "n1", { mark: "open", markedAt: 50 }),
		]);

		const step1 = applyFormulaSubmit(
			initial,
			{
				language: "en",
				results: [
					{ from: 1, result: "right" },
					{ from: 2, result: "right" },
					{ from: 3, result: "wrong" },
					{ from: 4, result: "unclear" },
				],
				newEntries: [],
				newQuestions: [],
				seenAgain: [
					{ entryId: "f_unmarked", exam: "E1", from: 1 },
					{ entryId: "f_open", exam: "E2", from: 2 },
					{ entryId: "f_later", exam: "E3", from: 3 },
					{ entryId: "f_unclear", exam: "E4", from: 4 },
				],
			},
			routes,
			[makeQuestion("q1", 100), makeQuestion("q2", 100), makeQuestion("q3", 100), makeQuestion("q4", 100)],
		);

		assert.equal(step1.entries[0]!.mark, undefined);
		assert.equal(step1.entries[0]!.markedAt, 100);
		assert.equal(step1.entries[1]!.mark, "later");
		assert.equal(step1.entries[1]!.markedAt, 100);
		assert.equal(step1.entries[2]!.mark, "open");
		assert.equal(step1.entries[2]!.markedAt, 100);
		assert.equal(step1.entries[3]!.mark, "open");
		assert.equal(step1.entries[3]!.markedAt, 50);

		// later stays later on right; open goes back to later on right
		const step2 = applyFormulaSubmit(
			step1,
			{
				language: "en",
				results: [
					{ from: 1, result: "right" },
					{ from: 2, result: "right" },
				],
				newEntries: [],
				newQuestions: [],
				seenAgain: [
					{ entryId: "f_open", exam: "E5", from: 1 },
					{ entryId: "f_later", exam: "E6", from: 2 },
				],
			},
			routes,
			[makeQuestion("q5", 200), makeQuestion("q6", 200)],
		);

		assert.equal(step2.entries[1]!.mark, "later");
		assert.equal(step2.entries[1]!.markedAt, 200);
		assert.equal(step2.entries[2]!.mark, "later");
		assert.equal(step2.entries[2]!.markedAt, 200);
	});

	// plan 051 part 2: wrong in one exam, then right on the same entry from another exam -> later; wrong then right within one batch -> later
	it("overrides open with later across exams and within one batch ordered oldest at first", () => {
		const sheet1 = applyFormulaSubmit(
			makeSheet([], { nextId: 1 }),
			{
				language: "en",
				results: [{ from: 1, result: "wrong" }],
				newEntries: [],
				newQuestions: [
					{
						nodeId: "n1",
						question: "What is trace?",
						answer: "Sum of diagonal entries.",
						route: null,
						exams: [{ exam: "Exam A", from: 1 }],
					},
				],
				seenAgain: [],
			},
			routes,
			[makeQuestion("q1", 100)],
		);
		assert.equal(sheet1.entries[0]!.mark, "open");

		const sheet2 = applyFormulaSubmit(
			sheet1,
			{
				language: "en",
				results: [{ from: 1, result: "right" }],
				newEntries: [],
				newQuestions: [],
				seenAgain: [{ entryId: "f1", exam: "Exam B", from: 1 }],
			},
			routes,
			[makeQuestion("q2", 200)],
		);
		assert.equal(sheet2.entries[0]!.mark, "later");
		assert.equal(sheet2.entries[0]!.markedAt, 200);

		// Within one batch, even if the newer question appears earlier in the batch array
		const oneBatch = applyFormulaSubmit(
			makeSheet([], { nextId: 1 }),
			{
				language: "en",
				results: [
					{ from: 1, result: "right" },
					{ from: 2, result: "wrong" },
				],
				newEntries: [],
				newQuestions: [
					{
						nodeId: "n1",
						question: "What is rank?",
						answer: "Dimension of column space.",
						route: null,
						exams: [
							{ exam: "Exam B", from: 1 },
							{ exam: "Exam A", from: 2 },
						],
					},
				],
				seenAgain: [],
			},
			routes,
			[makeQuestion("q_new", 300), makeQuestion("q_old", 150)],
		);
		assert.equal(oneBatch.entries[0]!.mark, "later");
		assert.equal(oneBatch.entries[0]!.markedAt, 300);
	});

	// plan 051 part 2: an older wrong answer collected after a newer right one leaves the mark
	it("skips a judged question not newer than markedAt so an older wrong answer leaves the mark", () => {
		const sheet = makeSheet([questionEntry("f1", "n1", { mark: "later", markedAt: 200 })]);
		const next = applyFormulaSubmit(
			sheet,
			{
				language: "en",
				results: [
					{ from: 1, result: "wrong" },
					{ from: 2, result: "wrong" },
				],
				newEntries: [],
				newQuestions: [],
				seenAgain: [
					{ entryId: "f1", exam: "Older Exam", from: 1 },
					{ entryId: "f1", exam: "Equal Exam", from: 2 },
				],
			},
			routes,
			[makeQuestion("q_older", 100), makeQuestion("q_equal", 200)],
		);
		assert.equal(next.entries[0]!.mark, "later");
		assert.equal(next.entries[0]!.markedAt, 200);
	});
});

describe("formula-sheet-queue passes batch questions to applyFormulaSubmit", () => {
	// plan 051 part 2: src/server/formula-sheet-queue.ts passes the batch to applyFormulaSubmit
	it("saves mark and markedAt from the batch question timestamp when run via queue", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-fq-mark-"));
		try {
			const filePath = path.join(dir, "notes.md");
			fs.writeFileSync(filePath, "");
			const ask = {
				id: "a1",
				role: "assistant",
				timestamp: 1000,
				content: [
					{ type: "text", text: "From RS_2526.pdf:" },
					{ type: "toolCall", id: "c1", name: "recall", arguments: { nodeId: "n1", question: "Define kernel", correctAnswer: "Ax = 0" } },
				],
				stopReason: "toolUse",
			} as unknown as LhMessage;
			const res = {
				...newAnswerResult("c1", "recall", {
					kind: "recall",
					questionText: "Define kernel",
					dontKnow: false,
					answers: [],
					text: "I don't know",
					answeredAt: "2026-12-07T00:00:00.000Z",
				}),
				id: "r1",
				timestamp: 4321,
			} as LhMessage;
			const reply = {
				id: "a2",
				role: "assistant",
				timestamp: 5000,
				content: [{ type: "text", text: "It is {x : Ax = 0}." }],
				stopReason: "stop",
			} as unknown as LhMessage;

			let chat: ChatRecord = {
				id: "chat_mark",
				title: "LA",
				createdAt: "2026-12-07T00:00:00.000Z",
				updatedAt: "2026-12-07T00:00:00.000Z",
				messages: [ask, res, reply],
				tree: baseTree(),
				courseMaterial: baseMaterial(),
				formulaSheet: makeSheet([], { path: filePath }),
			};
			const jobs = new Map<string, JobRecord>();
			let seq = 0;

			const chatStore: Pick<ChatStore, "getChat" | "setFormulaSheet"> = {
				getChat: (id) => (id === chat.id ? chat : null),
				setFormulaSheet: (id, sheet) => {
					if (id === chat.id) chat = { ...chat, formulaSheet: sheet };
				},
			};
			const jobStore: Pick<JobStore, "createJob" | "updateJob"> = {
				createJob: (init: CreateJobInit) => {
					const now = new Date().toISOString();
					const j: JobRecord = {
						id: `j_${++seq}`,
						kind: init.kind,
						chatId: init.chatId,
						toolCallId: init.toolCallId,
						status: "running",
						activity: init.activity ?? "",
						createdAt: now,
						updatedAt: now,
					};
					jobs.set(j.id, j);
					return j;
				},
				updateJob: (id: string, patch: JobPatch) => {
					const j = jobs.get(id);
					if (!j) return null;
					const next = { ...j, ...patch };
					jobs.set(id, next);
					return next;
				},
			};

			const queue = createFormulaSheetQueue({
				chatStore,
				jobStore,
				collector: async () => ({
					value: {
						language: "en",
						results: [{ from: 1, result: "wrong" }],
						newEntries: [],
						newQuestions: [
							{
								nodeId: "n1",
								question: "Define kernel.",
								answer: "The set $\\{x : Ax = 0\\}$.",
								route: null,
								exams: [{ exam: "RS_2526", from: 1 }],
							},
						],
						seenAgain: [],
					},
					routes: [],
				}),
				readFile: readFormulaFile,
				writeFile: writeFormulaFile,
			});

			await queue.kick(chat.id);
			const entry = chat.formulaSheet?.entries[0];
			assert.ok(entry);
			assert.equal(entry.kind, "question");
			assert.equal(entry.mark, "open");
			assert.equal(entry.markedAt, 4321);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});
