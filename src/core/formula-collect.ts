import { Type, type Static } from "typebox";
import { userFacingTextOf, type LhMessage } from "./native-messages.ts";
import { fileCategory, type CourseFile, type CourseMaterial, type NodeMethod } from "./contracts/course.ts";
import type { PlanTree } from "./contracts/plan.ts";
import type { FormulaEntry, FormulaSheet } from "./contracts/formula-sheet.ts";

export const FormulaSubmitSchema = Type.Object({
	language: Type.Union([Type.Literal("de"), Type.Literal("en")]),
	results: Type.Array(
		Type.Object({
			from: Type.Number(),
			result: Type.Union([Type.Literal("right"), Type.Literal("wrong"), Type.Literal("unclear")]),
		}),
	),
	newEntries: Type.Array(
		Type.Object({
			nodeId: Type.String(),
			title: Type.String(),
			formulas: Type.Array(Type.String()),
			steps: Type.Array(Type.String()),
			example: Type.Object({
				source: Type.String(),
				text: Type.String(),
			}),
			route: Type.Union([Type.Number(), Type.Null()]),
			exams: Type.Array(
				Type.Object({
					exam: Type.String(),
					from: Type.Number(),
				}),
			),
		}),
	),
	newQuestions: Type.Array(
		Type.Object({
			nodeId: Type.String(),
			question: Type.String(),
			answer: Type.String(),
			route: Type.Union([Type.Number(), Type.Null()]),
			exams: Type.Array(
				Type.Object({
					exam: Type.String(),
					from: Type.Number(),
				}),
			),
		}),
	),
	seenAgain: Type.Array(
		Type.Object({
			entryId: Type.String(),
			exam: Type.String(),
			from: Type.Number(),
			variant: Type.Optional(Type.String()),
		}),
	),
});

export type FormulaSubmit = Static<typeof FormulaSubmitSchema>;

export interface AnsweredExamQuestion {
	key: string; // `${assistant message id}:${toolCallId}`
	at?: number; // timestamp of the question's tool result message
	nodeId?: string; // the call's nodeId argument
	taught: string; // teacher text above the question
	question: string; // question + details
	solution: string; // correctAnswer, plus explanation when the call has one
	answer: string; // the learner's answer
	reply: string; // the teacher's next reply
}

const EXAM_TOOLS: ReadonlySet<string> = new Set(["quiz", "probe", "explain", "recall"]);
const BATCH_QUESTIONS = 6;
const BATCH_CHARS = 40_000;
const PATTERN_CAP = 20;
const DATE_RE = /\b\d{2}\.\d{2}\.\d{4}\b/g;

function baseName(path: string): string {
	return path.split(/[\\/]/).pop() || path;
}

function endedBadly(message: { stopReason?: unknown }): boolean {
	return message.stopReason === "error" || message.stopReason === "aborted";
}

function asText(value: unknown): string {
	if (typeof value === "string") return value;
	if (typeof value === "number" || typeof value === "boolean") return String(value);
	return value === undefined || value === null ? "" : JSON.stringify(value);
}

function examFiles(material: CourseMaterial | undefined): CourseFile[] {
	return (material?.files ?? []).filter((f) => f.binding && fileCategory(f) === "exam");
}

/** The ticked exam files a text names: by base name (any case) or by a date found in the source of one of their patterns. */
function namedExamFiles(text: string, material: CourseMaterial): CourseFile[] {
	const lower = text.toLowerCase();
	return examFiles(material).filter((file) => {
		if (lower.includes(baseName(file.path).toLowerCase())) return true;
		return (material.examPatterns ?? []).some((p) => {
			if (p.path !== file.path) return false;
			return (p.source.match(DATE_RE) ?? []).some((date) => text.includes(date));
		});
	});
}

function answerText(details: unknown, content: unknown): string {
	const d = (details ?? {}) as {
		dontKnow?: boolean;
		answers?: Array<{ label?: string }>;
		text?: string;
		other?: string;
	};
	const parts: string[] = [];
	if (d.dontKnow) parts.push("(the student did not know)");
	if (Array.isArray(d.answers)) for (const a of d.answers) if (a.label) parts.push(a.label);
	if (d.text) parts.push(d.text);
	if (d.other) parts.push(d.other);
	if (parts.length > 0) return parts.join("\n");
	return userFacingTextOf(content).join("\n");
}

export function answeredExamQuestions(
	messages: readonly LhMessage[],
	material: CourseMaterial | undefined,
): AnsweredExamQuestion[] {
	if (!material || examFiles(material).length === 0) return [];
	const out: AnsweredExamQuestion[] = [];
	for (let i = 0; i < messages.length; i++) {
		const message = messages[i]!;
		if (message.role !== "assistant" || endedBadly(message)) continue;
		const taught = userFacingTextOf(message.content).join("\n\n");
		for (const block of message.content) {
			if (block.type !== "toolCall" || !EXAM_TOOLS.has(block.name)) continue;
			const args = (block.arguments ?? {}) as Record<string, unknown>;
			let resultAt = -1;
			for (let j = i + 1; j < messages.length; j++) {
				const m = messages[j]!;
				if (m.role === "toolResult" && m.toolCallId === block.id) {
					resultAt = j;
					break;
				}
			}
			if (resultAt < 0) continue;
			const result = messages[resultAt] as { isError?: boolean; details?: unknown; content?: unknown };
			if (result.isError) continue;
			if ((result.details as { dismissed?: boolean } | undefined)?.dismissed) continue;
			let reply = "";
			for (let j = resultAt + 1; j < messages.length; j++) {
				const m = messages[j]!;
				if (m.role !== "assistant" || endedBadly(m)) continue;
				const text = userFacingTextOf(m.content).join("\n\n");
				if (text) {
					reply = text;
					break;
				}
			}
			if (!reply) continue;
			const named = taught + "\n" + Object.values(args).map(asText).join("\n");
			if (namedExamFiles(named, material).length === 0) continue;
			const question = [asText(args.question), asText(args.details)].filter(Boolean).join("\n");
			const solution = [asText(args.correctAnswer), asText(args.explanation)].filter(Boolean).join("\n");
			out.push({
				key: `${message.id}:${block.id}`,
				at: (messages[resultAt] as { timestamp?: number }).timestamp ?? 0,
				...(typeof args.nodeId === "string" && args.nodeId ? { nodeId: args.nodeId } : {}),
				taught,
				question,
				solution,
				answer: answerText(result.details, result.content),
				reply,
			});
		}
	}
	return out;
}

function questionChars(q: AnsweredExamQuestion): number {
	return q.taught.length + q.question.length + q.solution.length + q.answer.length + q.reply.length;
}

export function formulaBatches(questions: readonly AnsweredExamQuestion[]): AnsweredExamQuestion[][] {
	const batches: AnsweredExamQuestion[][] = [];
	let current: AnsweredExamQuestion[] = [];
	let chars = 0;
	for (const q of questions) {
		const size = questionChars(q);
		if (current.length > 0 && (current.length >= BATCH_QUESTIONS || chars + size > BATCH_CHARS)) {
			batches.push(current);
			current = [];
			chars = 0;
		}
		current.push(q);
		chars += size;
	}
	if (current.length > 0) batches.push(current);
	return batches;
}

/** The course routes of a topic: ticked files only; a conflict with `chosen` gives that file's route, an unresolved one all of them. */
function routesAt(material: CourseMaterial, nodeId: string, binding: ReadonlySet<string>): NodeMethod[] {
	const methods = material.methods.filter((m) => m.nodeId === nodeId && binding.has(m.path));
	const conflict = material.conflicts.find(
		(c) => c.nodeId === nodeId && c.paths.filter((p) => binding.has(p)).length >= 2,
	);
	if (conflict?.chosen && binding.has(conflict.chosen) && conflict.paths.includes(conflict.chosen)) {
		return methods.filter((m) => m.path === conflict.chosen);
	}
	return methods;
}

export function buildFormulaPrompt(input: {
	questions: readonly AnsweredExamQuestion[];
	tree: PlanTree;
	material: CourseMaterial;
	entries: readonly FormulaEntry[];
}): { prompt: string; routes: NodeMethod[] } {
	const { questions, tree, material, entries } = input;
	const allTopics = questions.some((q) => !q.nodeId);
	const topicIds = new Set(allTopics ? tree.nodes.map((n) => n.id) : questions.map((q) => q.nodeId!));
	const unitOf = (nodeId: string) => tree.units?.find((u) => u.nodeIds.includes(nodeId))?.title;
	const topics = tree.nodes.filter((n) => topicIds.has(n.id));

	const binding = new Set(material.files.filter((f) => f.binding).map((f) => f.path));
	const routes = topics.flatMap((n) => routesAt(material, n.id, binding));

	const text = questions.map((q) => [q.taught, q.question, q.solution, q.answer, q.reply].join("\n")).join("\n");
	const named = new Set(namedExamFiles(text, material).map((f) => f.path));
	const patterns = (material.examPatterns ?? [])
		.filter((p) => named.has(p.path) && topicIds.has(p.nodeId))
		.slice(0, PATTERN_CAP);

	const lines: string[] = ["# Plan topics"];
	for (const n of topics) lines.push(`- ${n.id}: ${n.title}${unitOf(n.id) ? ` (unit: ${unitOf(n.id)})` : ""}`);
	lines.push("", "# Course routes");
	if (routes.length === 0) lines.push("(none)");
	routes.forEach((m, i) => {
		const pages = m.pages ? `, ${m.pages}` : "";
		lines.push(`${i + 1}. [${m.nodeId}] ${baseName(m.path)}${pages}: ${m.method}`);
	});
	lines.push("", "# Existing entries");
	if (entries.length === 0) lines.push("(none)");
	for (const e of entries) {
		const state = e.frozen === "edited" ? " locked" : e.frozen === "deleted" ? " removed" : "";
		const isQuestion = e.kind === "question";
		const head = `- ${e.id} [${e.nodeId}] (${isQuestion ? "question" : "recipe"}${state}) ${isQuestion ? (e.question ?? "") : e.title}`;
		lines.push(`${head} | exams: ${e.exams.join("; ") || "(none)"}`);
		if (!topicIds.has(e.nodeId)) continue;
		if (isQuestion) {
			lines.push(`  Answer: ${e.answer ?? ""}`);
		} else {
			if (e.formulas.length > 0) lines.push(`  Formulas: ${e.formulas.join(" ; ")}`);
			e.steps.forEach((s, i) => lines.push(`  Step ${i + 1}: ${s}`));
			lines.push(`  Example (${e.example.source}): ${e.example.text}`);
		}
		for (const v of e.variants ?? []) lines.push(`  Variant (${v.exam}): ${v.text}`);
	}
	lines.push("", "# Exam patterns");
	if (patterns.length === 0) lines.push("(none)");
	for (const p of patterns) lines.push(`- [${p.nodeId}] ${p.source}${p.pages ? `, ${p.pages}` : ""}: ${p.pattern}`);
	lines.push("", "# Answered exam questions");
	questions.forEach((q, i) => {
		lines.push(
			"",
			`## Question ${i + 1}${q.nodeId ? ` [${q.nodeId}]` : ""}`,
			`Tutor text above the question:\n${q.taught}`,
			`Question:\n${q.question}`,
			`Model solution:\n${q.solution}`,
			`Student's answer:\n${q.answer}`,
			`Tutor's reply:\n${q.reply}`,
		);
	});
	return { prompt: lines.join("\n"), routes };
}

function hasComment(value: string): boolean {
	return value.includes("<!--") || value.includes("-->");
}

function lengthProblem(field: string, v: string, min: number, max: number): string | null {
	return v.length < min || v.length > max ? `${field} must be ${min} to ${max} characters long.` : null;
}

export function formulaSubmitProblem(
	value: FormulaSubmit,
	ctx: { tree: PlanTree; routes: readonly NodeMethod[]; entries: readonly FormulaEntry[]; questions: readonly AnsweredExamQuestion[] },
): string | null {
	const nodes = new Set(ctx.tree.nodes.map((n) => n.id));
	const entryById = new Map(ctx.entries.map((e) => [e.id, e]));
	const count = ctx.questions.length;
	const badFrom = (from: number): boolean => !Number.isInteger(from) || from < 1 || from > count;

	const seen = new Set<number>();
	for (const [i, r] of value.results.entries()) {
		if (badFrom(r.from)) return `results[${i}].from must be the number of a given question (1 to ${count}).`;
		if (seen.has(r.from)) return `results[${i}].from ${r.from} has more than one result.`;
		seen.add(r.from);
	}
	if (seen.size !== count) return `results must hold exactly one result per given question (${count}).`;

	for (const [i, q] of value.newQuestions.entries()) {
		const at = `newQuestions[${i}]`;
		if (!nodes.has(q.nodeId)) return `${at}.nodeId "${q.nodeId}" is not a topic of the plan.`;
		if (q.route !== null) {
			const route = Number.isInteger(q.route) ? ctx.routes[q.route - 1] : undefined;
			if (!route) return `${at}.route must be null or the number of a listed course route.`;
			if (route.nodeId !== q.nodeId) return `${at}.route ${q.route} belongs to another topic than nodeId "${q.nodeId}".`;
		}
		const problem =
			lengthProblem(`${at}.question`, q.question, 1, 600) ??
			lengthProblem(`${at}.answer`, q.answer, 1, 900) ??
			(q.exams.length < 1 ? `${at}.exams must name at least one exam.` : null);
		if (problem) return problem;
		for (const [j, x] of q.exams.entries()) {
			const p = lengthProblem(`${at}.exams[${j}]`, x.exam, 1, 80);
			if (p) return p;
			if (badFrom(x.from)) return `${at}.exams[${j}].from must be the number of a given question.`;
		}
		const texts: Array<[string, string]> = [
			["nodeId", q.nodeId],
			["question", q.question],
			["answer", q.answer],
			...q.exams.map((x, j): [string, string] => [`exams[${j}]`, x.exam]),
		];
		for (const [field, text] of texts) {
			if (hasComment(text)) return `${at}.${field} must not contain "<!--" or "-->".`;
		}
	}

	for (const [i, e] of value.newEntries.entries()) {
		const at = `newEntries[${i}]`;
		if (!nodes.has(e.nodeId)) return `${at}.nodeId "${e.nodeId}" is not a topic of the plan.`;
		if (e.route !== null) {
			const route = Number.isInteger(e.route) ? ctx.routes[e.route - 1] : undefined;
			if (!route) return `${at}.route must be null or the number of a listed course route.`;
			if (route.nodeId !== e.nodeId) return `${at}.route ${e.route} belongs to another topic than nodeId "${e.nodeId}".`;
		}
		const problem =
			lengthProblem(`${at}.title`, e.title, 1, 120) ??
			(/[\r\n]/.test(e.title) ? `${at}.title must be one line.` : null) ??
			(e.steps.length < 1 || e.steps.length > 12 ? `${at}.steps must hold 1 to 12 steps.` : null) ??
			(e.formulas.length > 12 ? `${at}.formulas must hold at most 12 formulas.` : null) ??
			(e.exams.length < 1 ? `${at}.exams must name at least one exam.` : null) ??
			lengthProblem(`${at}.example.text`, e.example.text, 1, 700) ??
			lengthProblem(`${at}.example.source`, e.example.source, 1, 80);
		if (problem) return problem;
		for (const [j, s] of e.steps.entries()) {
			const p = lengthProblem(`${at}.steps[${j}]`, s, 0, 400);
			if (p) return p;
		}
		for (const [j, f] of e.formulas.entries()) {
			const p = lengthProblem(`${at}.formulas[${j}]`, f, 0, 300);
			if (p) return p;
		}
		for (const [j, x] of e.exams.entries()) {
			const p = lengthProblem(`${at}.exams[${j}]`, x.exam, 1, 80);
			if (p) return p;
			if (badFrom(x.from)) return `${at}.exams[${j}].from must be the number of a given question.`;
		}
		const texts: Array<[string, string]> = [
			["nodeId", e.nodeId],
			["title", e.title],
			["example.source", e.example.source],
			["example.text", e.example.text],
			...e.formulas.map((f, j): [string, string] => [`formulas[${j}]`, f]),
			...e.steps.map((s, j): [string, string] => [`steps[${j}]`, s]),
			...e.exams.map((x, j): [string, string] => [`exams[${j}]`, x.exam]),
		];
		for (const [field, text] of texts) {
			if (hasComment(text)) return `${at}.${field} must not contain "<!--" or "-->".`;
		}
	}
	for (const [i, s] of value.seenAgain.entries()) {
		const at = `seenAgain[${i}]`;
		const entry = entryById.get(s.entryId);
		if (!entry) return `${at}.entryId "${s.entryId}" is not an existing entry.`;
		const p = lengthProblem(`${at}.exam`, s.exam, 1, 80);
		if (p) return p;
		if (hasComment(s.exam)) return `${at}.exam must not contain "<!--" or "-->".`;
		if (badFrom(s.from)) return `${at}.from must be the number of a given question.`;
		if (s.variant !== undefined) {
			if (entry.frozen) return `${at}.variant is not allowed: entry ${s.entryId} is ${entry.frozen === "edited" ? "locked" : "removed"}.`;
			const v = lengthProblem(`${at}.variant`, s.variant, 1, 500);
			if (v) return v;
			if (hasComment(s.variant)) return `${at}.variant must not contain "<!--" or "-->".`;
		}
	}
	return null;
}

export function applyFormulaSubmit(
	sheet: FormulaSheet,
	value: FormulaSubmit,
	routes: readonly NodeMethod[],
	questions: readonly AnsweredExamQuestion[],
): FormulaSheet {
	const keys = questions.map((q) => q.key);
	const next = structuredClone(sheet);
	if (next.entries.length === 0) next.language = value.language;
	/** Judged questions (their `from` numbers) each touched entry is linked to. */
	const linked = new Map<string, Set<number>>();
	const link = (id: string, from: number): void => {
		const set = linked.get(id) ?? new Set<number>();
		set.add(from);
		linked.set(id, set);
	};
	for (const s of value.seenAgain) {
		const entry = next.entries.find((e) => e.id === s.entryId);
		if (!entry) continue;
		if (!entry.exams.includes(s.exam)) entry.exams.push(s.exam);
		if (s.variant !== undefined) {
			const variants = (entry.variants ??= []);
			if (!variants.some((v) => v.text === s.variant)) variants.push({ text: s.variant, exam: s.exam });
		}
		link(entry.id, s.from);
	}
	for (const e of value.newEntries) {
		const route = e.route === null ? undefined : routes[e.route - 1];
		for (const x of e.exams) link(`f${next.nextId}`, x.from);
		next.entries.push({
			id: `f${next.nextId}`,
			nodeId: e.nodeId,
			title: e.title,
			formulas: [...e.formulas],
			steps: [...e.steps],
			example: { source: e.example.source, text: e.example.text },
			...(route ? { course: { file: baseName(route.path), ...(route.pages ? { pages: route.pages } : {}) } } : {}),
			exams: [...new Set(e.exams.map((x) => x.exam))],
		});
		next.nextId += 1;
	}
	for (const q of value.newQuestions) {
		const route = q.route === null ? undefined : routes[q.route - 1];
		for (const x of q.exams) link(`f${next.nextId}`, x.from);
		next.entries.push({
			id: `f${next.nextId}`,
			nodeId: q.nodeId,
			kind: "question",
			title: "",
			formulas: [],
			steps: [],
			example: { source: "", text: "" },
			question: q.question,
			answer: q.answer,
			...(route ? { course: { file: baseName(route.path), ...(route.pages ? { pages: route.pages } : {}) } } : {}),
			exams: [...new Set(q.exams.map((x) => x.exam))],
		});
		next.nextId += 1;
	}
	for (const [id, froms] of linked) {
		const entry = next.entries.find((e) => e.id === id)!;
		const judged = [...froms]
			.map((from) => ({ result: value.results.find((r) => r.from === from)?.result, at: questions[from - 1]?.at }))
			.filter((x): x is { result: "right" | "wrong" | "unclear"; at: number } => x.result !== undefined && x.at !== undefined)
			.sort((a, b) => a.at - b.at);
		for (const j of judged) {
			if (entry.markedAt !== undefined && j.at <= entry.markedAt) continue;
			if (j.result === "unclear") continue;
			if (j.result === "wrong") entry.mark = "open";
			else if (entry.mark === "open") entry.mark = "later";
			entry.markedAt = j.at;
		}
	}
	for (const key of keys) if (!next.handled.includes(key)) next.handled.push(key);
	return next;
}
