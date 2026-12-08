import { digestOf } from "./course-notes.ts";
import type { FormulaEntry, FormulaSheet } from "./contracts/formula-sheet.ts";
import type { PlanTree } from "./contracts/plan.ts";

const LABELS = {
	de: {
		formulas: "Formeln",
		recipe: "Rezept",
		example: "Beispiel",
		source: "Quelle",
		appears: "Kommt vor in",
		page: "S.",
		tutor: "Weg des Tutors, nicht aus deinen Unterlagen",
		question: "F",
		answer: "A",
		variants: "Varianten",
		status: "Stand",
		open: "⚠ noch nicht richtig beantwortet",
		later: "✓ erst falsch, später richtig",
		questions: "Wissensfragen",
	},
	en: {
		formulas: "Formulas",
		recipe: "Recipe",
		example: "Example",
		source: "Source",
		appears: "Appears in",
		page: "p.",
		tutor: "Tutor's method, not from your course material",
		question: "Q",
		answer: "A",
		variants: "Variants",
		status: "Status",
		open: "⚠ not answered correctly yet",
		later: "✓ wrong at first, right later",
		questions: "Knowledge questions",
	},
} as const;

/** A bare formula (no `$`) with LaTeX-like characters is wrapped in `$...$`; anything else stays as it is. */
function formulaText(formula: string): string {
	return !formula.includes("$") && /[\\=^_]/.test(formula) ? `$${formula.trim()}$` : formula;
}

const PAGE_LABEL = /^(?:(?:seiten|seite|pages|page)\.?|(?:pp|p|s)\.)(?=\s|$|\d)/i;

/** The page text without leading page labels ("S.", "Seite", "pp.", "page" ..., repeated ones too). */
function pagesWithoutLabel(pages: string): string {
	let rest = pages.trim();
	for (let m = PAGE_LABEL.exec(rest); m; m = PAGE_LABEL.exec(rest)) rest = rest.slice(m[0].length).trim();
	return rest;
}

/** One entry as Markdown, without the entry comments and without a trailing newline. */
export function renderFormulaEntry(entry: FormulaEntry, language: "de" | "en"): string {
	const l = LABELS[language];
	const out: string[] = [];
	const variants = (): void => {
		if (!entry.variants || entry.variants.length === 0) return;
		out.push(`**${l.variants}**`);
		for (const v of entry.variants) out.push(`- ${v.text} (${v.exam})`);
		out.push("");
	};
	if (entry.kind === "question") {
		out.push(`**${l.question}:** ${entry.question ?? ""}`, "", `**${l.answer}:** ${entry.answer ?? ""}`, "");
		variants();
	} else {
		out.push(`#### ${entry.title}`, "");
		if (entry.formulas.length > 0) {
			out.push(`**${l.formulas}:**`);
			for (const f of entry.formulas) out.push(`- ${formulaText(f)}`);
			out.push("");
		}
		out.push(`**${l.recipe}**`);
		entry.steps.forEach((s, i) => out.push(`${i + 1}. ${s}`));
		out.push("");
		out.push(`**${l.example}** (${entry.example.source}): ${entry.example.text}`);
		out.push("");
		variants();
	}
	let source: string;
	if (entry.course) {
		const pages = entry.course.pages ? pagesWithoutLabel(entry.course.pages) : "";
		source = pages ? `${entry.course.file}, ${l.page} ${pages}` : entry.course.file;
	} else {
		source = l.tutor;
	}
	out.push(`**${l.source}:** ${source}`);
	out.push("");
	out.push(`**${l.appears}:** ${entry.exams.join(" · ")}`);
	if (entry.mark) {
		out.push("");
		out.push(`**${l.status}:** ${entry.mark === "open" ? l.open : l.later}`);
	}
	return out.join("\n");
}

const clean = (line: string): string => line.replace(/\r$/, "").trim();

function blockMarks(lines: string[], chatId: string): { starts: number[]; ends: number[] } {
	const start = `<!-- lh:formulas ${chatId} -->`;
	const end = `<!-- /lh:formulas ${chatId} -->`;
	const starts: number[] = [];
	const ends: number[] = [];
	lines.forEach((line, i) => {
		const c = clean(line);
		if (c === start) starts.push(i);
		else if (c === end) ends.push(i);
	});
	return { starts, ends };
}

/** True when either block comment of this chat is present. */
export function hasFormulaBlock(text: string, chatId: string): boolean {
	const { starts, ends } = blockMarks(text.split("\n"), chatId);
	return starts.length > 0 || ends.length > 0;
}

interface Parsed {
	s: number;
	e: number;
	entries: Map<string, { start: number; end: number }>;
	units: { id: string; idx: number }[];
	topics: { id: string; idx: number }[];
	questions: { id: string; idx: number }[];
}

function parseBlock(lines: string[], chatId: string): Parsed | null {
	const { starts, ends } = blockMarks(lines, chatId);
	if (starts.length !== 1 || ends.length !== 1) return null;
	const s = starts[0]!;
	const e = ends[0]!;
	if (s > e) return null;
	const entries = new Map<string, { start: number; end: number }>();
	const units: Parsed["units"] = [];
	const topics: Parsed["topics"] = [];
	const questions: Parsed["questions"] = [];
	let open: { id: string; start: number } | null = null;
	for (let i = s + 1; i < e; i++) {
		const c = clean(lines[i]!);
		const entryOpen = /^<!-- lh:entry (\S+) -->$/.exec(c);
		if (entryOpen) {
			if (open) return null;
			open = { id: entryOpen[1]!, start: i };
			continue;
		}
		if (c === "<!-- /lh:entry -->") {
			if (!open) continue;
			if (entries.has(open.id)) return null;
			entries.set(open.id, { start: open.start, end: i });
			open = null;
			continue;
		}
		if (open) continue;
		const unit = /^<!-- lh:unit (\S+) -->$/.exec(c);
		if (unit) units.push({ id: unit[1]!, idx: i });
		const topic = /^<!-- lh:topic (\S+) -->$/.exec(c);
		if (topic) topics.push({ id: topic[1]!, idx: i });
		const question = /^<!-- lh:questions (\S+) -->$/.exec(c);
		if (question) questions.push({ id: question[1]!, idx: i });
	}
	if (open) return null;
	return { s, e, entries, units, topics, questions };
}

function bodyFingerprint(lines: string[], start: number, end: number): string {
	const body = lines
		.slice(start + 1, end)
		.map((l) => l.replace(/\r$/, ""))
		.join("\n")
		.replace(/\s+$/, "");
	return digestOf(body);
}

function nodeRank(tree: PlanTree, id: string): number {
	const i = tree.nodes.findIndex((n) => n.id === id);
	return i < 0 ? Number.POSITIVE_INFINITY : i;
}

function unitRank(tree: PlanTree, id: string): number {
	const i = (tree.units ?? []).findIndex((u) => u.id === id);
	return i < 0 ? Number.POSITIVE_INFINITY : i;
}

/** Index after the last non-blank line in [from, to), at least `from`. */
function afterLastContent(lines: string[], from: number, to: number): number {
	let i = to;
	while (i > from && clean(lines[i - 1]!) === "") i--;
	return i;
}

function insertEntry(
	lines: string[],
	parsed: Parsed,
	entry: FormulaEntry,
	language: "de" | "en",
	tree: PlanTree,
	cr: string,
): void {
	const { s, e } = parsed;
	const markerIdx = [...parsed.units, ...parsed.topics].map((m) => m.idx).sort((a, b) => a - b);
	const nextMarker = (idx: number): number => markerIdx.find((m) => m > idx) ?? e;
	const entryLines = [
		`<!-- lh:entry ${entry.id} -->`,
		...renderFormulaEntry(entry, language).split("\n"),
		"<!-- /lh:entry -->",
	];
	const isQuestion = entry.kind === "question";
	const questionHead = [
		`<!-- lh:questions ${entry.nodeId} -->`,
		`#### ${LABELS[language].questions}`,
		"",
	];
	const node = tree.nodes.find((n) => n.id === entry.nodeId);
	const topicChunk = [`<!-- lh:topic ${entry.nodeId} -->`, `### ${node?.title ?? entry.nodeId}`, ""];
	const unit = (tree.units ?? []).find((u) => u.nodeIds.includes(entry.nodeId));
	const newTopicEntry = isQuestion ? [...questionHead, ...entryLines] : entryLines;

	let at: number;
	let chunk: string[];
	const topic = parsed.topics.find((t) => t.id === entry.nodeId);
	if (topic) {
		const range = nextMarker(topic.idx);
		const qm = parsed.questions.find((q) => q.id === entry.nodeId && q.idx > topic.idx && q.idx < range);
		const inTopic = [...parsed.entries.values()].filter((x) => x.start > topic.idx && x.end < range);
		const lastEnd = (list: { end: number }[]): number => list.reduce((m, x) => (x.end > m ? x.end : m), -1);
		let anchor: number;
		if (isQuestion && !qm) {
			anchor = lastEnd(inTopic);
			chunk = [...questionHead, ...entryLines];
		} else if (isQuestion && qm) {
			anchor = lastEnd(inTopic.filter((x) => x.start > qm.idx));
			if (anchor < 0) anchor = qm.idx + 1;
			chunk = entryLines;
		} else {
			anchor = lastEnd(qm ? inTopic.filter((x) => x.start < qm.idx) : inTopic);
			if (anchor < 0 && qm) anchor = qm.idx - 1;
			chunk = entryLines;
		}
		if (anchor < 0) anchor = clean(lines[topic.idx + 1] ?? "").startsWith("#") ? topic.idx + 1 : topic.idx;
		at = anchor + 1;
	} else {
		const rank = nodeRank(tree, entry.nodeId);
		const firstLater = (scope: { id: string; idx: number }[]) =>
			scope.find((t) => nodeRank(tree, t.id) > rank);
		const unitMark = unit ? parsed.units.find((u) => u.id === unit.id) : undefined;
		if (!unit) {
			// no unit (plan without units, or unknown topic): topics at block level
			const later = (tree.units ?? []).length === 0 ? firstLater(parsed.topics) : undefined;
			at = later ? later.idx : afterLastContent(lines, s + 1, e);
			chunk = [...topicChunk, ...newTopicEntry];
		} else if (unitMark) {
			const unitEnd = parsed.units.find((u) => u.idx > unitMark.idx)?.idx ?? e;
			const inUnit = parsed.topics.filter((t) => t.idx > unitMark.idx && t.idx < unitEnd);
			const later = firstLater(inUnit);
			at = later ? later.idx : afterLastContent(lines, unitMark.idx + 1, unitEnd);
			chunk = [...topicChunk, ...newTopicEntry];
		} else {
			const rankU = unitRank(tree, unit.id);
			const later = parsed.units.find((u) => unitRank(tree, u.id) > rankU);
			at = later ? later.idx : afterLastContent(lines, s + 1, e);
			chunk = [`<!-- lh:unit ${unit.id} -->`, `## ${unit.title}`, "", ...topicChunk, ...newTopicEntry];
		}
	}
	const out = [...chunk];
	if (at > s + 1 && clean(lines[at - 1]!) !== "") out.unshift("");
	if (at < e && clean(lines[at]!) !== "") out.push("");
	lines.splice(at, 0, ...out.map((l) => l + cr));
}

/**
 * Brings the chat's block in the Markdown file in line with the sheet: inserts new
 * entries, updates unedited ones, freezes edited and deleted ones. Nothing else in the
 * text is touched. Inputs are not mutated.
 */
export function syncFormulaFile(input: {
	text: string;
	chatId: string;
	sheet: FormulaSheet;
	tree: PlanTree;
}): { ok: true; text: string; sheet: FormulaSheet } | { ok: false } {
	const { chatId, sheet, tree } = input;
	let text = input.text;
	const crlf = text.includes("\r\n");
	const eol = crlf ? "\r\n" : "\n";
	const cr = crlf ? "\r" : "";

	if (!hasFormulaBlock(text, chatId)) {
		if (sheet.started) return { ok: false };
		const newlines = (/(?:\r?\n)*$/.exec(text)?.[0].match(/\n/g) ?? []).length;
		const pad = text === "" ? "" : eol.repeat(Math.max(0, 2 - newlines));
		const block = `<!-- lh:formulas ${chatId} -->${eol}<!-- /lh:formulas ${chatId} -->`;
		text = text + pad + block + (input.text === "" ? "" : eol);
	}

	const lines = text.split("\n");
	if (!parseBlock(lines, chatId)) return { ok: false };

	const entries: FormulaEntry[] = [];
	for (const original of sheet.entries) {
		let entry = { ...original };
		entries.push(entry);
		if (entry.frozen) continue;
		const parsed = parseBlock(lines, chatId);
		if (!parsed) return { ok: false };
		const found = parsed.entries.get(entry.id);
		const render = renderFormulaEntry(entry, sheet.language);
		const renderFp = digestOf(render.trimEnd());
		if (!found) {
			if (entry.written !== undefined) {
				entry.frozen = "deleted";
			} else {
				insertEntry(lines, parsed, entry, sheet.language, tree, cr);
				entry.written = renderFp;
			}
			continue;
		}
		const fp = bodyFingerprint(lines, found.start, found.end);
		if (entry.written !== undefined && fp === entry.written) {
			if (renderFp !== fp) {
				const body = render.split("\n").map((l) => l + cr);
				lines.splice(found.start + 1, found.end - found.start - 1, ...body);
				entry.written = renderFp;
			}
		} else if (fp === renderFp) {
			entry.written = renderFp;
		} else {
			entry.frozen = "edited";
		}
	}

	if (!parseBlock(lines, chatId)) return { ok: false };
	return { ok: true, text: lines.join("\n"), sheet: { ...sheet, started: true, entries } };
}
