import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { newAnswerResult, type LhMessage } from "../src/core/native-messages.ts";
import type { CourseMaterial, ExamPattern, NodeMethod } from "../src/core/contracts/course.ts";
import type { PlanTree } from "../src/core/contracts/plan.ts";
import type { FormulaEntry, FormulaSheet } from "../src/core/contracts/formula-sheet.ts";
import {
	answeredExamQuestions,
	applyFormulaSubmit,
	buildFormulaPrompt,
	formulaBatches,
	formulaSubmitProblem,
	type AnsweredExamQuestion,
	type FormulaSubmit,
} from "../src/core/formula-collect.ts";

function assistantCall(
	id: string,
	text: string,
	call: { id: string; name: string; args: Record<string, unknown> },
	stopReason: "toolUse" | "stop" | "error" | "aborted" = "toolUse",
): LhMessage {
	const content: unknown[] = [];
	if (text) content.push({ type: "text", text });
	content.push({ type: "toolCall", id: call.id, name: call.name, arguments: call.args });
	return { id, role: "assistant", content, stopReason } as unknown as LhMessage;
}

function assistantText(
	id: string,
	text: string,
	stopReason: "stop" | "error" | "aborted" = "stop",
): LhMessage {
	return {
		id,
		role: "assistant",
		content: text ? [{ type: "text", text }] : [],
		stopReason,
	} as unknown as LhMessage;
}

function answerResult(
	id: string,
	toolCallId: string,
	toolName: string,
	opts: { text?: string; dismissed?: boolean; isError?: boolean } = {},
): LhMessage {
	const msg = newAnswerResult(toolCallId, toolName, {
		kind: toolName === "quiz" || toolName === "probe" ? "quiz" : toolName === "ask_user_question" ? "ask" : "explain",
		questionText: "Q",
		dontKnow: false,
		answers: [],
		text: opts.text ?? "42",
		...(opts.dismissed ? { dismissed: true } : {}),
		answeredAt: "2026-12-07T00:00:00.000Z",
	});
	return { ...msg, id, ...(opts.isError ? { isError: true } : {}) } as LhMessage;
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
		examPatterns: [
			{
				nodeId: "n1",
				path: "/courses/RS_2526.pdf",
				source: "Klausur 06.02.2026 A4b",
				pattern: "Compute eigenvalues",
			},
		],
		...overrides,
	};
}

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

describe("answeredExamQuestions", () => {
	// plan 049 part 2: counts an answered explain naming RS_2526.pdf
	it("counts an answered explain naming RS_2526.pdf", () => {
		const messages: LhMessage[] = [
			assistantCall("a1", "From RS_2526.pdf task 1:", {
				id: "c1",
				name: "explain",
				args: { nodeId: "n1", type: "check", question: "Find det(A)", details: "Show steps", correctAnswer: "det(A) = 5" },
			}),
			answerResult("r1", "c1", "explain", { text: "5" }),
			assistantText("a2", "Correct, det(A) = 5."),
		];
		const out = answeredExamQuestions(messages, baseMaterial());
		assert.equal(out.length, 1);
		assert.equal(out[0]!.key, "a1:c1");
		assert.equal(out[0]!.nodeId, "n1");
		assert.ok(out[0]!.taught.includes("RS_2526.pdf"));
		assert.ok(out[0]!.question.includes("Find det(A)"));
		assert.ok(out[0]!.question.includes("Show steps"));
		assert.ok(out[0]!.solution.includes("det(A) = 5"));
		assert.ok(out[0]!.answer.includes("5"));
		assert.ok(out[0]!.reply.includes("Correct, det(A) = 5."));
	});

	// plan 049 part 2: counts file name in other case (case-insensitive base name match)
	it("counts a quiz naming the exam file in different case", () => {
		const messages: LhMessage[] = [
			assistantCall("a1", "Let us try rs_2526.pdf.", {
				id: "c1",
				name: "quiz",
				args: {
					nodeId: "n1",
					type: "check",
					question: "What is trace?",
					options: [{ label: "1" }, { label: "2" }],
					explanation: "Sum of diagonal",
					correctAnswer: "2",
				},
			}),
			answerResult("r1", "c1", "quiz", { text: "2" }),
			assistantText("a2", "Yes, 2."),
		];
		const out = answeredExamQuestions(messages, baseMaterial());
		assert.equal(out.length, 1);
		assert.ok(out[0]!.solution.includes("2"));
		assert.ok(out[0]!.solution.includes("Sum of diagonal"));
	});

	// plan 049 part 2: counts one naming only 06.02.2026 (date in source of exam pattern belonging to ticked exam file)
	it("counts a question naming only 06.02.2026 from an exam pattern", () => {
		const messages: LhMessage[] = [
			assistantCall("a1", "Exam 06.02.2026:", {
				id: "c1",
				name: "recall",
				args: { question: "State the formula", correctAnswer: "Ax = lambda x" },
			}),
			answerResult("r1", "c1", "recall", { text: "Ax = lambda x" }),
			assistantText("a2", "Spot on."),
		];
		const out = answeredExamQuestions(messages, baseMaterial());
		assert.equal(out.length, 1);
		assert.equal(out[0]!.nodeId, undefined);
	});

	// plan 049 part 2: exam name in call arguments counts, and transcript order is preserved
	it("counts when exam name is in call arguments and preserves transcript order", () => {
		const messages: LhMessage[] = [
			assistantCall("a1", "", {
				id: "c1",
				name: "probe",
				args: { question: "RS_2526.pdf Q1", options: [{ label: "A" }, { label: "B" }], explanation: "Because A", correctAnswer: "A" },
			}),
			answerResult("r1", "c1", "probe", { text: "A" }),
			assistantText("a2", "Right."),
			assistantCall("a3", "Next from 06.02.2026:", {
				id: "c2",
				name: "explain",
				args: { nodeId: "n1", type: "check", question: "Q2", correctAnswer: "B" },
			}),
			answerResult("r2", "c2", "explain", { text: "B" }),
			assistantText("a4", "Good."),
		];
		const out = answeredExamQuestions(messages, baseMaterial());
		assert.deepEqual(out.map((q) => q.key), ["a1:c1", "a3:c2"]);
	});

	// plan 049 part 2: does not count unanswered
	it("does not count an unanswered question", () => {
		const messages: LhMessage[] = [
			assistantCall("a1", "RS_2526.pdf:", {
				id: "c1",
				name: "explain",
				args: { nodeId: "n1", type: "check", question: "Q", correctAnswer: "A" },
			}),
		];
		assert.deepEqual(answeredExamQuestions(messages, baseMaterial()), []);
	});

	// plan 049 part 2: does not count answered but no teacher reply yet
	it("does not count when there is no teacher reply yet", () => {
		const messages: LhMessage[] = [
			assistantCall("a1", "RS_2526.pdf:", {
				id: "c1",
				name: "explain",
				args: { nodeId: "n1", type: "check", question: "Q", correctAnswer: "A" },
			}),
			answerResult("r1", "c1", "explain", { text: "A" }),
		];
		assert.deepEqual(answeredExamQuestions(messages, baseMaterial()), []);
	});

	// plan 049 part 2: does not count when reply ended in error or aborted or has no learner-facing text
	it("does not count when reply ended in error, aborted, or lacks learner-facing text", () => {
		const base: LhMessage[] = [
			assistantCall("a1", "RS_2526.pdf:", {
				id: "c1",
				name: "explain",
				args: { nodeId: "n1", type: "check", question: "Q", correctAnswer: "A" },
			}),
			answerResult("r1", "c1", "explain", { text: "A" }),
		];
		assert.deepEqual(answeredExamQuestions([...base, assistantText("a2", "Err", "error")], baseMaterial()), []);
		assert.deepEqual(answeredExamQuestions([...base, assistantText("a2", "Abort", "aborted")], baseMaterial()), []);
		assert.deepEqual(answeredExamQuestions([...base, assistantText("a2", "")], baseMaterial()), []);
	});

	// plan 049 part 2: does not count when asking assistant ended in error/aborted or toolResult isError
	it("does not count when asking assistant errored/aborted or result isError", () => {
		const erroredAsk: LhMessage[] = [
			assistantCall("a1", "RS_2526.pdf:", { id: "c1", name: "explain", args: { question: "Q", correctAnswer: "A" } }, "error"),
			answerResult("r1", "c1", "explain", { text: "A" }),
			assistantText("a2", "Reply"),
		];
		assert.deepEqual(answeredExamQuestions(erroredAsk, baseMaterial()), []);

		const abortedAsk: LhMessage[] = [
			assistantCall("a1", "RS_2526.pdf:", { id: "c1", name: "explain", args: { question: "Q", correctAnswer: "A" } }, "aborted"),
			answerResult("r1", "c1", "explain", { text: "A" }),
			assistantText("a2", "Reply"),
		];
		assert.deepEqual(answeredExamQuestions(abortedAsk, baseMaterial()), []);

		const erroredResult: LhMessage[] = [
			assistantCall("a1", "RS_2526.pdf:", { id: "c1", name: "explain", args: { question: "Q", correctAnswer: "A" } }),
			answerResult("r1", "c1", "explain", { text: "A", isError: true }),
			assistantText("a2", "Reply"),
		];
		assert.deepEqual(answeredExamQuestions(erroredResult, baseMaterial()), []);
	});

	// plan 049 part 2: does not count dismissed
	it("does not count a dismissed question", () => {
		const messages: LhMessage[] = [
			assistantCall("a1", "RS_2526.pdf:", {
				id: "c1",
				name: "explain",
				args: { nodeId: "n1", type: "check", question: "Q", correctAnswer: "A" },
			}),
			answerResult("r1", "c1", "explain", { dismissed: true }),
			assistantText("a2", "Okay, skipping."),
		];
		assert.deepEqual(answeredExamQuestions(messages, baseMaterial()), []);
	});

	// plan 049 part 2: does not count ask_user_question listing the exam files
	it("does not count ask_user_question even when listing exam files", () => {
		const messages: LhMessage[] = [
			assistantCall("a1", "Which exam? RS_2526.pdf or 06.02.2026?", {
				id: "c1",
				name: "ask_user_question",
				args: { question: "Pick RS_2526.pdf?" },
			}),
			answerResult("r1", "c1", "ask_user_question", { text: "Yes" }),
			assistantText("a2", "Great."),
		];
		assert.deepEqual(answeredExamQuestions(messages, baseMaterial()), []);
	});

	// plan 049 part 2: does not count unticked exam file, material file, or unmatched date
	it("does not count unticked exam file, category material file, or unmatched date", () => {
		const mat = baseMaterial({
			files: [
				{ path: "/courses/unticked_exam.pdf", addedAt: "2026-12-01T00:00:00.000Z", via: "learner", binding: false, status: "assigned", category: "exam" },
				{ path: "/courses/script.pdf", addedAt: "2026-12-01T00:00:00.000Z", via: "learner", binding: true, status: "assigned", category: "material" },
				{ path: "/courses/RS_2526.pdf", addedAt: "2026-12-01T00:00:00.000Z", via: "learner", binding: true, status: "assigned", category: "exam" },
			],
		});
		const make = (taught: string): LhMessage[] => [
			assistantCall("a1", taught, { id: "c1", name: "explain", args: { question: "Q", correctAnswer: "A" } }),
			answerResult("r1", "c1", "explain", { text: "A" }),
			assistantText("a2", "Done."),
		];
		assert.deepEqual(answeredExamQuestions(make("From unticked_exam.pdf:"), mat), []);
		assert.deepEqual(answeredExamQuestions(make("From script.pdf:"), mat), []);
		assert.deepEqual(answeredExamQuestions(make("From 99.99.9999:"), mat), []);
	});

	// plan 049 part 2: no exam file -> empty list
	it("returns empty list when material is undefined or has no ticked exam files", () => {
		const messages: LhMessage[] = [
			assistantCall("a1", "RS_2526.pdf:", { id: "c1", name: "explain", args: { question: "Q", correctAnswer: "A" } }),
			answerResult("r1", "c1", "explain", { text: "A" }),
			assistantText("a2", "Done."),
		];
		assert.deepEqual(answeredExamQuestions(messages, undefined), []);
		assert.deepEqual(answeredExamQuestions(messages, baseMaterial({ files: [] })), []);
	});
});

describe("formulaBatches", () => {
	const smallQ = (i: number): AnsweredExamQuestion => ({
		key: `a${i}:c${i}`,
		at: 0,
		nodeId: "n1",
		taught: "t",
		question: "q",
		solution: "s",
		answer: "a",
		reply: "r",
	});

	// plan 049 part 2: empty list produces no batches
	it("returns empty array for empty input", () => {
		assert.deepEqual(formulaBatches([]), []);
	});

	// plan 049 part 2: 7 small questions -> 6 + 1
	it("splits 7 small questions into batches of 6 and 1", () => {
		const qs = Array.from({ length: 7 }, (_, i) => smallQ(i));
		const batches = formulaBatches(qs);
		assert.equal(batches.length, 2);
		assert.equal(batches[0]!.length, 6);
		assert.equal(batches[1]!.length, 1);
	});

	// plan 049 part 2: at most 40,000 characters per batch; a single larger question is its own batch
	it("splits by 40,000-character limit and puts a 50,000-character question alone", () => {
		const big: AnsweredExamQuestion = {
			key: "big:1",
			at: 0,
			taught: "x".repeat(50_000),
			question: "q",
			solution: "s",
			answer: "a",
			reply: "r",
		};
		const batches = formulaBatches([smallQ(1), big, smallQ(2)]);
		assert.equal(batches.length, 3);
		assert.deepEqual(batches.map((b) => b.map((q) => q.key)), [["a1:c1"], ["big:1"], ["a2:c2"]]);
	});

	// plan 049 part 2: at most 40,000 characters (all text fields together) per batch
	it("counts all text fields together when filling a batch", () => {
		const mid = (key: string): AnsweredExamQuestion => ({
			key,
			at: 0,
			taught: "x".repeat(5_000),
			question: "x".repeat(5_000),
			solution: "x".repeat(5_000),
			answer: "x".repeat(5_000),
			reply: "x".repeat(5_000),
		});
		const batches = formulaBatches([mid("k1"), mid("k2")]);
		assert.deepEqual(batches.map((b) => b.map((q) => q.key)), [["k1"], ["k2"]]);
	});
});

describe("buildFormulaPrompt", () => {
	// plan 049 part 2: chosen conflict shows one route, unresolved conflict shows both, other topic's routes are absent, existing entries listed
	it("renders topics, conflict-filtered routes, existing entries, and questions", () => {
		const routeA: NodeMethod = { nodeId: "n1", path: "/courses/a.pdf", pages: "S. 1-2", method: "Method A" };
		const routeB: NodeMethod = { nodeId: "n1", path: "/courses/b.pdf", pages: "S. 3-4", method: "Method B" };
		const routeOther: NodeMethod = { nodeId: "n2", path: "/courses/a.pdf", pages: "S. 5", method: "Other topic method" };

		const entries: FormulaEntry[] = [
			{
				id: "f1",
				nodeId: "n1",
				title: "Existing entry",
				formulas: ["$x=1$"],
				steps: ["Step 1"],
				example: { source: "06.02.2026", text: "ex" },
				exams: ["06.02.2026"],
			},
		];
		const questions: AnsweredExamQuestion[] = [
			{ key: "a1:c1", nodeId: "n1", taught: "RS_2526.pdf", question: "Q1", solution: "S1", answer: "A1", reply: "R1" },
		];

		// Chosen conflict -> only chosen route
		const chosenMat = baseMaterial({
			files: [
				{ path: "/courses/a.pdf", addedAt: "2026-12-01T00:00:00.000Z", via: "learner", binding: true, status: "assigned", category: "material" },
				{ path: "/courses/b.pdf", addedAt: "2026-12-01T00:00:00.000Z", via: "learner", binding: true, status: "assigned", category: "material" },
				{ path: "/courses/RS_2526.pdf", addedAt: "2026-12-01T00:00:00.000Z", via: "learner", binding: true, status: "assigned", category: "exam" },
			],
			methods: [routeA, routeB, routeOther],
			conflicts: [{ nodeId: "n1", paths: ["/courses/a.pdf", "/courses/b.pdf"], chosen: "/courses/a.pdf" }],
		});
		const chosenRes = buildFormulaPrompt({ questions, tree: baseTree(), material: chosenMat, entries });
		assert.equal(chosenRes.routes.length, 1);
		assert.ok(chosenRes.prompt.includes("Method A"));
		assert.ok(!chosenRes.prompt.includes("Method B"));
		assert.ok(!chosenRes.prompt.includes("Other topic method"));
		assert.ok(chosenRes.prompt.includes("Existing entry"));
		assert.ok(chosenRes.prompt.includes("Linear Algebra"));

		// Unresolved conflict -> both routes
		const unresolvedMat = {
			...chosenMat,
			conflicts: [{ nodeId: "n1", paths: ["/courses/a.pdf", "/courses/b.pdf"] }],
		};
		const unresolvedRes = buildFormulaPrompt({ questions, tree: baseTree(), material: unresolvedMat, entries });
		assert.equal(unresolvedRes.routes.length, 2);
		assert.ok(unresolvedRes.prompt.includes("Method A"));
		assert.ok(unresolvedRes.prompt.includes("Method B"));
	});

	// plan 049 part 2: question without nodeId includes all topics; exam patterns capped at 20
	it("includes all topics when a question has no nodeId and caps exam patterns at 20", () => {
		const patterns: ExamPattern[] = Array.from({ length: 25 }, (_, i) => ({
			nodeId: "n1",
			path: "/courses/RS_2526.pdf",
			source: "06.02.2026",
			pattern: `Pattern #${i + 1}`,
		}));
		const mat = baseMaterial({
			files: [
				{ path: "/courses/a.pdf", addedAt: "2026-12-01T00:00:00.000Z", via: "learner", binding: true, status: "assigned", category: "material" },
				{ path: "/courses/RS_2526.pdf", addedAt: "2026-12-01T00:00:00.000Z", via: "learner", binding: true, status: "assigned", category: "exam" },
			],
			methods: [
				{ nodeId: "n1", path: "/courses/a.pdf", method: "Method 1" },
				{ nodeId: "n2", path: "/courses/a.pdf", method: "Method 2" },
			],
			examPatterns: patterns,
		});
		const questions: AnsweredExamQuestion[] = [
			{ key: "a1:c1", at: 0, taught: "RS_2526.pdf", question: "Q1", solution: "S1", answer: "A1", reply: "R1" },
		];
		const res = buildFormulaPrompt({ questions, tree: baseTree(), material: mat, entries: [] });
		assert.equal(res.routes.length, 2);
		assert.ok(res.prompt.includes("Pattern #20"));
		assert.ok(!res.prompt.includes("Pattern #21"));
	});

	// plan 049 part 2: routes only from ticked course files; exam patterns only from named exam files for the questions' topics
	it("leaves out unticked methods and patterns of unnamed exams or other topics", () => {
		const mat = baseMaterial({
			files: [
				{ path: "/courses/a.pdf", addedAt: "2026-12-01T00:00:00.000Z", via: "learner", binding: true, status: "assigned", category: "material" },
				{ path: "/courses/off.pdf", addedAt: "2026-12-01T00:00:00.000Z", via: "learner", binding: false, status: "assigned", category: "material" },
				{ path: "/courses/RS_2526.pdf", addedAt: "2026-12-01T00:00:00.000Z", via: "learner", binding: true, status: "assigned", category: "exam" },
				{ path: "/courses/Other.pdf", addedAt: "2026-12-01T00:00:00.000Z", via: "learner", binding: true, status: "assigned", category: "exam" },
			],
			methods: [
				{ nodeId: "n1", path: "/courses/a.pdf", method: "Ticked method" },
				{ nodeId: "n1", path: "/courses/off.pdf", method: "Unticked method" },
			],
			examPatterns: [
				{ nodeId: "n1", path: "/courses/RS_2526.pdf", source: "06.02.2026", pattern: "Named pattern" },
				{ nodeId: "n1", path: "/courses/Other.pdf", source: "01.01.2025", pattern: "Unnamed exam pattern" },
				{ nodeId: "n2", path: "/courses/RS_2526.pdf", source: "06.02.2026", pattern: "Other topic pattern" },
			],
		});
		const questions: AnsweredExamQuestion[] = [
			{ key: "a1:c1", at: 0, nodeId: "n1", taught: "RS_2526.pdf", question: "Q1", solution: "S1", answer: "A1", reply: "R1" },
		];
		const res = buildFormulaPrompt({ questions, tree: baseTree(), material: mat, entries: [] });
		assert.equal(res.routes.length, 1);
		assert.ok(res.prompt.includes("Ticked method"));
		assert.ok(!res.prompt.includes("Unticked method"));
		assert.ok(res.prompt.includes("Named pattern"));
		assert.ok(!res.prompt.includes("Unnamed exam pattern"));
		assert.ok(!res.prompt.includes("Other topic pattern"));
	});
});

describe("formulaSubmitProblem", () => {
	const routes: NodeMethod[] = [{ nodeId: "n1", path: "/courses/a.pdf", pages: "S. 1", method: "M" }];
	const entries: FormulaEntry[] = [
		{
			id: "f1",
			nodeId: "n1",
			title: "Existing",
			formulas: [],
			steps: ["S"],
			example: { source: "06.02.2026", text: "ex" },
			exams: ["06.02.2026"],
		},
	];
	const questions: AnsweredExamQuestion[] = [
		{ key: "a1:c1", at: 0, nodeId: "n1", taught: "RS_2526.pdf", question: "Q1", solution: "S1", answer: "A1", reply: "R1" },
	];
	const ctx = { tree: baseTree(), routes, entries, questions };

	function validSubmit(): FormulaSubmit {
		return {
			language: "de",
			results: [{ from: 1, result: "right" }],
			newEntries: [
				{
					nodeId: "n1",
					title: "Characteristic polynomial",
					formulas: ["$\\det(A - \\lambda I) = 0$"],
					steps: ["Set up $A - \\lambda I$", "Solve for $\\lambda$"],
					example: { source: "06.02.2026 A4b", text: "det([[2-l,0],[0,3-l]])=0 -> l=2,3" },
					route: 1,
					exams: [{ exam: "06.02.2026 A4b", from: 1 }],
				},
			],
			newQuestions: [],
			seenAgain: [{ entryId: "f1", exam: "07.02.2026 A1", from: 1 }],
		};
	}

	// plan 049 part 2: a valid value gives null; empty lists are valid
	it("returns null for valid submit and for empty lists", () => {
		assert.equal(formulaSubmitProblem(validSubmit(), ctx), null);
		assert.equal(
			formulaSubmitProblem({ language: "en", results: [{ from: 1, result: "right" }], newEntries: [], newQuestions: [], seenAgain: [] }, ctx),
			null,
		);
	});

	// plan 049 part 2: rejects unknown nodeId, bad route, and missing entryId
	it("rejects unknown nodeId, invalid route, and missing entryId", () => {
		const badNode = validSubmit();
		badNode.newEntries[0]!.nodeId = "missing";
		assert.equal(typeof formulaSubmitProblem(badNode, ctx), "string");

		const badRouteRange = validSubmit();
		badRouteRange.newEntries[0]!.route = 2;
		assert.equal(typeof formulaSubmitProblem(badRouteRange, ctx), "string");

		const badRouteTopic = validSubmit();
		badRouteTopic.newEntries[0]!.nodeId = "n2";
		badRouteTopic.newEntries[0]!.route = 1; // route 1 belongs to n1
		assert.equal(typeof formulaSubmitProblem(badRouteTopic, ctx), "string");

		const badSeen = validSubmit();
		badSeen.seenAgain[0]!.entryId = "f999";
		assert.equal(typeof formulaSubmitProblem(badSeen, ctx), "string");
	});

	// plan 049 part 2: enforces field length/count bounds and forbids HTML comments
	it("rejects out-of-bounds title, steps, formulas, example, exams, and HTML comments", () => {
		const multilineTitle = validSubmit();
		multilineTitle.newEntries[0]!.title = "Line 1\nLine 2";
		assert.equal(typeof formulaSubmitProblem(multilineTitle, ctx), "string");

		const longTitle = validSubmit();
		longTitle.newEntries[0]!.title = "a".repeat(121);
		assert.equal(typeof formulaSubmitProblem(longTitle, ctx), "string");

		const noSteps = validSubmit();
		noSteps.newEntries[0]!.steps = [];
		assert.equal(typeof formulaSubmitProblem(noSteps, ctx), "string");

		const tooManySteps = validSubmit();
		tooManySteps.newEntries[0]!.steps = Array.from({ length: 13 }, () => "step");
		assert.equal(typeof formulaSubmitProblem(tooManySteps, ctx), "string");

		const longStep = validSubmit();
		longStep.newEntries[0]!.steps = ["a".repeat(401)];
		assert.equal(typeof formulaSubmitProblem(longStep, ctx), "string");

		const tooManyFormulas = validSubmit();
		tooManyFormulas.newEntries[0]!.formulas = Array.from({ length: 13 }, () => "$x$");
		assert.equal(typeof formulaSubmitProblem(tooManyFormulas, ctx), "string");

		const longFormula = validSubmit();
		longFormula.newEntries[0]!.formulas = ["a".repeat(301)];
		assert.equal(typeof formulaSubmitProblem(longFormula, ctx), "string");

		const longExampleText = validSubmit();
		longExampleText.newEntries[0]!.example.text = "a".repeat(701);
		assert.equal(typeof formulaSubmitProblem(longExampleText, ctx), "string");

		const emptyExampleSource = validSubmit();
		emptyExampleSource.newEntries[0]!.example.source = "";
		assert.equal(typeof formulaSubmitProblem(emptyExampleSource, ctx), "string");

		const emptyTitle = validSubmit();
		emptyTitle.newEntries[0]!.title = "";
		assert.equal(typeof formulaSubmitProblem(emptyTitle, ctx), "string");

		const emptyExampleText = validSubmit();
		emptyExampleText.newEntries[0]!.example.text = "";
		assert.equal(typeof formulaSubmitProblem(emptyExampleText, ctx), "string");

		const longExampleSource = validSubmit();
		longExampleSource.newEntries[0]!.example.source = "a".repeat(81);
		assert.equal(typeof formulaSubmitProblem(longExampleSource, ctx), "string");

		const emptyExam = validSubmit();
		emptyExam.newEntries[0]!.exams = [{ exam: "", from: 1 }];
		assert.equal(typeof formulaSubmitProblem(emptyExam, ctx), "string");

		const longExam = validSubmit();
		longExam.newEntries[0]!.exams = [{ exam: "a".repeat(81), from: 1 }];
		assert.equal(typeof formulaSubmitProblem(longExam, ctx), "string");

		const nullRoute = validSubmit();
		nullRoute.newEntries[0]!.route = null;
		assert.equal(formulaSubmitProblem(nullRoute, ctx), null);

		const noExams = validSubmit();
		noExams.newEntries[0]!.exams = [];
		assert.equal(typeof formulaSubmitProblem(noExams, ctx), "string");

		const commentTitle = validSubmit();
		commentTitle.newEntries[0]!.title = "Title <!-- hidden -->";
		assert.equal(typeof formulaSubmitProblem(commentTitle, ctx), "string");

		const commentEnd = validSubmit();
		commentEnd.seenAgain[0]!.exam = "07.02.2026 -->";
		assert.equal(typeof formulaSubmitProblem(commentEnd, ctx), "string");
	});

	// plan 049 part 2: boundary of 12 steps is accepted
	it("accepts an entry with the maximum 12 steps", () => {
		const maxSteps = validSubmit();
		maxSteps.newEntries[0]!.steps = Array.from({ length: 12 }, (_, i) => `Step ${i + 1}`);
		assert.equal(formulaSubmitProblem(maxSteps, ctx), null);
	});
});

describe("applyFormulaSubmit", () => {
	const routes: NodeMethod[] = [{ nodeId: "n1", path: "/courses/Linear Algebra.pdf", pages: "S. 20–27", method: "M" }];

	function baseSheet(overrides: Partial<FormulaSheet> = {}): FormulaSheet {
		return {
			path: "/tmp/formulas.md",
			enabled: true,
			language: "en",
			started: false,
			nextId: 5,
			handled: ["a0:c0"],
			entries: [],
			...overrides,
		};
	}

	// plan 049 part 2: ids continue from nextId, course comes from route, route: null leaves course absent, input unchanged
	it("assigns f{nextId}, derives course from route, omits course for null route, and does not mutate input", () => {
		const sheet = baseSheet();
		const snapshot = structuredClone(sheet);
		const submit: FormulaSubmit = {
			language: "de",
			results: [
				{ from: 1, result: "right" },
				{ from: 2, result: "right" },
			],
			newEntries: [
				{
					nodeId: "n1",
					title: "Entry A",
					formulas: ["$a=b$"],
					steps: ["Do A"],
					example: { source: "06.02.2026", text: "ex" },
					route: 1,
					exams: [{ exam: "06.02.2026", from: 1 }],
				},
				{
					nodeId: "n1",
					title: "Entry B",
					formulas: [],
					steps: ["Do B"],
					example: { source: "06.02.2026", text: "ex" },
					route: null,
					exams: [{ exam: "06.02.2026", from: 2 }],
				},
			],
			newQuestions: [],
			seenAgain: [],
		};
		const qs: AnsweredExamQuestion[] = [
			{ key: "a0:c0", at: 100, taught: "", question: "Q0", solution: "S0", answer: "A0", reply: "R0" },
			{ key: "a1:c1", at: 200, taught: "", question: "Q1", solution: "S1", answer: "A1", reply: "R1" },
		];

		const next = applyFormulaSubmit(sheet, submit, routes, qs);
		assert.deepEqual(sheet, snapshot);
		assert.equal(next.nextId, 7);
		assert.equal(next.entries[0]!.id, "f5");
		assert.deepEqual(next.entries[0]!.course, { file: "Linear Algebra.pdf", pages: "S. 20–27" });
		assert.equal(next.entries[1]!.id, "f6");
		assert.equal(next.entries[1]!.course, undefined);
		assert.deepEqual(next.handled, ["a0:c0", "a1:c1"]);
		assert.equal(next.language, "de");
	});

	// plan 049 part 2: repeated exam is not doubled, frozen entries still gain seenAgain exam, language stays when entries non-empty
	it("deduplicates exams including on frozen entries and keeps language once entries exist", () => {
		const sheet = baseSheet({
			language: "en",
			entries: [
				{
					id: "f1",
					nodeId: "n1",
					title: "Frozen",
					formulas: [],
					steps: ["S"],
					example: { source: "06.02.2026", text: "ex" },
					exams: ["06.02.2026"],
					written: "hash",
					frozen: "edited",
				},
			],
		});
		const submit: FormulaSubmit = {
			language: "de",
			results: [],
			newEntries: [],
			newQuestions: [],
			seenAgain: [
				{ entryId: "f1", exam: "06.02.2026", from: 1 },
				{ entryId: "f1", exam: "07.02.2026", from: 1 },
			],
		};
		const next = applyFormulaSubmit(sheet, submit, routes, []);
		assert.deepEqual(next.entries[0]!.exams, ["06.02.2026", "07.02.2026"]);
		assert.equal(next.entries[0]!.frozen, "edited");
		assert.equal(next.entries[0]!.written, "hash");
		assert.equal(next.language, "en");
	});
});
