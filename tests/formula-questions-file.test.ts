import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	renderFormulaEntry,
	syncFormulaFile,
	type FormulaEntry,
	type FormulaSheet,
	type PlanTree,
} from "../src/core/index.ts";

function makeRecipe(overrides: Partial<FormulaEntry> = {}): FormulaEntry {
	return {
		id: "f1",
		nodeId: "sfb",
		title: "Title",
		formulas: ["$…$"],
		steps: ["…"],
		example: { source: "06.02.2026, A4b", text: "…" },
		course: { file: "mitschrift_2.pdf", pages: "23–24" },
		exams: ["06.02.2026 A4b", "24.01.2024 A3"],
		...overrides,
	};
}

function makeQuestion(overrides: Partial<FormulaEntry> = {}): FormulaEntry {
	return {
		id: "q1",
		nodeId: "sfb",
		kind: "question",
		title: "",
		formulas: [],
		steps: [],
		example: { source: "", text: "" },
		question: "Was versteht man unter einem flachen Ausgang?",
		answer: "…",
		course: { file: "mitschrift_2.pdf", pages: "30" },
		exams: ["11.12.2024 A6a"],
		...overrides,
	};
}

function makeSheet(overrides: Partial<FormulaSheet> = {}): FormulaSheet {
	return {
		path: "formulas.md",
		enabled: true,
		language: "de",
		started: false,
		nextId: 2,
		handled: [],
		entries: [],
		...overrides,
	};
}

function makeTree(overrides: Partial<PlanTree> = {}): PlanTree {
	return {
		nodes: [{ id: "sfb", title: "Zustandsregler: Eigenwertvorgabe, Ackermann" }],
		edges: [],
		units: [{ id: "u4", title: "Unit 4 · Zustandsraum", nodeIds: ["sfb"] }],
		version: 1,
		...overrides,
	};
}

describe("formula-questions-file", () => {
	// plan 051 part 1: question entry renders with F/Q, A/A, Quelle/Source, Kommt vor in/Appears in, and optional Stand/Status
	it("renders a question entry in German and English, and omits status line when mark is absent", () => {
		const marked = makeQuestion({ mark: "open" });
		assert.equal(
			renderFormulaEntry(marked, "de"),
			[
				"**F:** Was versteht man unter einem flachen Ausgang?",
				"",
				"**A:** …",
				"",
				"**Quelle:** mitschrift_2.pdf, S. 30",
				"",
				"**Kommt vor in:** 11.12.2024 A6a",
				"",
				"**Stand:** ⚠ noch nicht richtig beantwortet",
			].join("\n"),
		);

		assert.equal(
			renderFormulaEntry(marked, "en"),
			[
				"**Q:** Was versteht man unter einem flachen Ausgang?",
				"",
				"**A:** …",
				"",
				"**Source:** mitschrift_2.pdf, p. 30",
				"",
				"**Appears in:** 11.12.2024 A6a",
				"",
				"**Status:** ⚠ not answered correctly yet",
			].join("\n"),
		);

		const unmarked = makeQuestion({ mark: undefined });
		assert.equal(
			renderFormulaEntry(unmarked, "de"),
			[
				"**F:** Was versteht man unter einem flachen Ausgang?",
				"",
				"**A:** …",
				"",
				"**Quelle:** mitschrift_2.pdf, S. 30",
				"",
				"**Kommt vor in:** 11.12.2024 A6a",
			].join("\n"),
		);
	});

	// plan 051 part 1: both kinds render open and later status lines in German and English
	it("renders each status line in both languages on both recipe and question entries", () => {
		const rOpen = makeRecipe({ mark: "open" });
		const rLater = makeRecipe({ mark: "later" });
		const qOpen = makeQuestion({ mark: "open" });
		const qLater = makeQuestion({ mark: "later" });

		assert.ok(renderFormulaEntry(rOpen, "de").endsWith("\n\n**Stand:** ⚠ noch nicht richtig beantwortet"));
		assert.ok(renderFormulaEntry(rOpen, "en").endsWith("\n\n**Status:** ⚠ not answered correctly yet"));
		assert.ok(renderFormulaEntry(rLater, "de").endsWith("\n\n**Stand:** ✓ erst falsch, später richtig"));
		assert.ok(renderFormulaEntry(rLater, "en").endsWith("\n\n**Status:** ✓ wrong at first, right later"));

		assert.ok(renderFormulaEntry(qOpen, "de").endsWith("\n\n**Stand:** ⚠ noch nicht richtig beantwortet"));
		assert.ok(renderFormulaEntry(qOpen, "en").endsWith("\n\n**Status:** ⚠ not answered correctly yet"));
		assert.ok(renderFormulaEntry(qLater, "de").endsWith("\n\n**Stand:** ✓ erst falsch, später richtig"));
		assert.ok(renderFormulaEntry(qLater, "en").endsWith("\n\n**Status:** ✓ wrong at first, right later"));
	});

	// plan 051 part 1: both kinds show variants after answer or example, and omit heading when empty
	it("renders variants on both kinds and omits the heading when variants are absent or empty", () => {
		const recipeWithVariants = makeRecipe({
			variants: [
				{ text: "Sonderfall $a = 0$", exam: "01.07.2025 A2" },
				{ text: "Mehrfacher Eigenwert", exam: "11.12.2024 A1" },
			],
		});
		assert.equal(
			renderFormulaEntry(recipeWithVariants, "de"),
			[
				"#### Title",
				"",
				"**Formeln:**",
				"- $…$",
				"",
				"**Rezept**",
				"1. …",
				"",
				"**Beispiel** (06.02.2026, A4b): …",
				"",
				"**Varianten**",
				"- Sonderfall $a = 0$ (01.07.2025 A2)",
				"- Mehrfacher Eigenwert (11.12.2024 A1)",
				"",
				"**Quelle:** mitschrift_2.pdf, S. 23–24",
				"",
				"**Kommt vor in:** 06.02.2026 A4b · 24.01.2024 A3",
			].join("\n"),
		);

		const questionWithVariants = makeQuestion({
			variants: [{ text: "Mit Beispiel", exam: "01.07.2025 A3" }],
		});
		assert.equal(
			renderFormulaEntry(questionWithVariants, "en"),
			[
				"**Q:** Was versteht man unter einem flachen Ausgang?",
				"",
				"**A:** …",
				"",
				"**Variants**",
				"- Mit Beispiel (01.07.2025 A3)",
				"",
				"**Source:** mitschrift_2.pdf, p. 30",
				"",
				"**Appears in:** 11.12.2024 A6a",
			].join("\n"),
		);

		assert.equal(renderFormulaEntry(makeRecipe({ variants: [] }), "de").includes("**Varianten**"), false);
		assert.equal(renderFormulaEntry(makeQuestion({ variants: [] }), "en").includes("**Variants**"), false);
	});

	// plan 051 part 1: adding a variant to an unedited entry updates it in place via syncFormulaFile
	it("updates an unedited entry in place when a variant is added", () => {
		const tree = makeTree();
		const q1 = makeQuestion({ id: "q1" });
		const first = syncFormulaFile({
			text: "",
			chatId: "c1",
			sheet: makeSheet({ entries: [q1] }),
			tree,
		});
		assert.equal(first.ok, true);

		const updated: FormulaEntry = {
			...first.sheet.entries[0]!,
			variants: [{ text: "Zusatzfrage", exam: "01.07.2025 A4" }],
		};
		const second = syncFormulaFile({
			text: first.text,
			chatId: "c1",
			sheet: { ...first.sheet, entries: [updated] },
			tree,
		});
		assert.equal(second.ok, true);
		assert.equal(second.sheet.entries[0]?.frozen, undefined);
		assert.ok(second.text.includes("**Varianten**\n- Zusatzfrage (01.07.2025 A4)"));
		assert.equal(second.text.match(/<!-- lh:entry q1 -->/g)?.length, 1);
	});

	// plan 051 part 1: a recipe added after a question lands above <!-- lh:questions NODE_ID -->
	it("inserts a recipe added after a question above the questions heading", () => {
		const tree = makeTree();
		const q1 = makeQuestion({ id: "q1", nodeId: "sfb" });
		const first = syncFormulaFile({
			text: "",
			chatId: "c1",
			sheet: makeSheet({ entries: [q1] }),
			tree,
		});
		assert.equal(first.ok, true);

		const r1 = makeRecipe({ id: "r1", nodeId: "sfb" });
		const second = syncFormulaFile({
			text: first.text,
			chatId: "c1",
			sheet: { ...first.sheet, entries: [...first.sheet.entries, r1] },
			tree,
		});
		assert.equal(second.ok, true);
		assert.equal(second.text.match(/<!-- lh:questions sfb -->/g)?.length, 1);

		const idxTopic = second.text.indexOf("<!-- lh:topic sfb -->");
		const idxRecipe = second.text.indexOf("<!-- lh:entry r1 -->");
		const idxQHead = second.text.indexOf("<!-- lh:questions sfb -->");
		const idxQuestion = second.text.indexOf("<!-- lh:entry q1 -->");
		assert.ok(idxTopic !== -1 && idxRecipe > idxTopic && idxQHead > idxRecipe && idxQuestion > idxQHead);
	});

	// plan 051 part 1: a second question lands after the topic's last question
	it("inserts a second question below the first question", () => {
		const tree = makeTree();
		const q1 = makeQuestion({ id: "q1", nodeId: "sfb", question: "Frage 1?" });
		const q2 = makeQuestion({ id: "q2", nodeId: "sfb", question: "Frage 2?" });

		const first = syncFormulaFile({
			text: "",
			chatId: "c1",
			sheet: makeSheet({ entries: [q1] }),
			tree,
		});
		assert.equal(first.ok, true);

		const second = syncFormulaFile({
			text: first.text,
			chatId: "c1",
			sheet: { ...first.sheet, entries: [...first.sheet.entries, q2] },
			tree,
		});
		assert.equal(second.ok, true);
		assert.equal(second.text.match(/<!-- lh:questions sfb -->/g)?.length, 1);

		const idxQHead = second.text.indexOf("<!-- lh:questions sfb -->");
		const idxQ1 = second.text.indexOf("<!-- lh:entry q1 -->");
		const idxQ2 = second.text.indexOf("<!-- lh:entry q2 -->");
		assert.ok(idxQHead !== -1 && idxQ1 > idxQHead && idxQ2 > idxQ1);
	});

	// plan 051 part 1: a question added under an existing questions heading with no entries lands below the heading
	it("inserts a question below the heading when the questions block has no entries", () => {
		const tree = makeTree();
		const first = syncFormulaFile({
			text: "",
			chatId: "c1",
			sheet: makeSheet({ entries: [makeQuestion({ id: "q1" })] }),
			tree,
		});
		assert.equal(first.ok, true);
		const stripped = first.text.replace(/<!-- lh:entry q1 -->[\s\S]*?<!-- \/lh:entry -->/, "");
		const q2 = makeQuestion({ id: "q2", question: "Frage 2?" });
		const second = syncFormulaFile({
			text: stripped,
			chatId: "c1",
			sheet: {
				...first.sheet,
				entries: [{ ...first.sheet.entries[0]!, frozen: "deleted" }, q2],
			},
			tree,
		});
		assert.equal(second.ok, true);
		const idxHeading = second.text.indexOf("#### Wissensfragen");
		const idxQ2 = second.text.indexOf("<!-- lh:entry q2 -->");
		assert.ok(idxHeading !== -1 && idxQ2 > idxHeading);
		assert.ok(second.text.includes("<!-- lh:questions sfb -->\n#### Wissensfragen"));
	});

	// plan 051 part 1: a topic with only questions inserts <!-- lh:questions NODE_ID --> and #### Wissensfragen / #### Knowledge questions
	it("creates a topic with only questions in German and English", () => {
		const tree = makeTree();
		const q1 = makeQuestion({ id: "q1", nodeId: "sfb" });

		const de = syncFormulaFile({
			text: "",
			chatId: "c1",
			sheet: makeSheet({ language: "de", entries: [q1] }),
			tree,
		});
		assert.equal(de.ok, true);
		assert.ok(de.text.includes("<!-- lh:questions sfb -->\n#### Wissensfragen"));
		assert.ok(de.text.indexOf("<!-- lh:topic sfb -->") < de.text.indexOf("<!-- lh:questions sfb -->"));
		assert.ok(de.text.indexOf("#### Wissensfragen") < de.text.indexOf("<!-- lh:entry q1 -->"));

		const en = syncFormulaFile({
			text: "",
			chatId: "c1",
			sheet: makeSheet({ language: "en", entries: [q1] }),
			tree,
		});
		assert.equal(en.ok, true);
		assert.ok(en.text.includes("<!-- lh:questions sfb -->\n#### Knowledge questions"));
		assert.ok(en.text.indexOf("<!-- lh:topic sfb -->") < en.text.indexOf("<!-- lh:questions sfb -->"));
		assert.ok(en.text.indexOf("#### Knowledge questions") < en.text.indexOf("<!-- lh:entry q1 -->"));
	});

	// plan 051 part 1: a changed mark updates an unedited entry and leaves an edited one frozen
	it("updates an unedited entry when mark changes and leaves an edited entry untouched", () => {
		const tree = makeTree();
		const q1 = makeQuestion({ id: "q1", mark: "open" });

		const first = syncFormulaFile({
			text: "",
			chatId: "c1",
			sheet: makeSheet({ entries: [q1] }),
			tree,
		});
		assert.equal(first.ok, true);
		assert.ok(first.text.includes("**Stand:** ⚠ noch nicht richtig beantwortet"));

		const updated = syncFormulaFile({
			text: first.text,
			chatId: "c1",
			sheet: {
				...first.sheet,
				entries: [{ ...first.sheet.entries[0]!, mark: "later", markedAt: 2000 }],
			},
			tree,
		});
		assert.equal(updated.ok, true);
		assert.equal(updated.sheet.entries[0]?.frozen, undefined);
		assert.ok(updated.text.includes("**Stand:** ✓ erst falsch, später richtig"));
		assert.equal(updated.text.includes("⚠ noch nicht richtig beantwortet"), false);

		const editedText = updated.text.replace("**A:** …", "**A:** Eigene Antwort");
		const frozen = syncFormulaFile({
			text: editedText,
			chatId: "c1",
			sheet: updated.sheet,
			tree,
		});
		assert.equal(frozen.ok, true);
		assert.equal(frozen.sheet.entries[0]?.frozen, "edited");

		const afterFreeze = syncFormulaFile({
			text: frozen.text,
			chatId: "c1",
			sheet: {
				...frozen.sheet,
				entries: [{ ...frozen.sheet.entries[0]!, mark: "open", markedAt: 3000 }],
			},
			tree,
		});
		assert.equal(afterFreeze.ok, true);
		assert.equal(afterFreeze.sheet.entries[0]?.frozen, "edited");
		assert.equal(afterFreeze.text, frozen.text);
	});

	// plan 051 part 1: a recipe-only topic has no questions line; adding a question inserts it after the last entry
	it("inserts the questions line only once a question is added to a topic with recipes", () => {
		const tree = makeTree();
		const r1 = makeRecipe({ id: "r1", nodeId: "sfb" });
		const first = syncFormulaFile({
			text: "",
			chatId: "c1",
			sheet: makeSheet({ entries: [r1] }),
			tree,
		});
		assert.equal(first.ok, true);
		assert.equal(first.text.includes("<!-- lh:questions sfb -->"), false);

		const second = syncFormulaFile({
			text: first.text,
			chatId: "c1",
			sheet: { ...first.sheet, entries: [...first.sheet.entries, makeQuestion({ id: "q1" })] },
			tree,
		});
		assert.equal(second.ok, true);
		const idxRecipe = second.text.indexOf("<!-- lh:entry r1 -->");
		const idxQHead = second.text.indexOf("<!-- lh:questions sfb -->");
		const idxHeading = second.text.indexOf("#### Wissensfragen");
		const idxQuestion = second.text.indexOf("<!-- lh:entry q1 -->");
		assert.ok(idxRecipe !== -1 && idxQHead > idxRecipe && idxHeading > idxQHead && idxQuestion > idxHeading);
	});

	// plan 051 part 1: deleted entries are left alone and foreign text is never touched
	it("does not re-insert a deleted question and keeps foreign text", () => {
		const tree = makeTree();
		const q1 = makeQuestion({ id: "q1", mark: "open" });
		const first = syncFormulaFile({
			text: "",
			chatId: "c1",
			sheet: makeSheet({ entries: [q1] }),
			tree,
		});
		assert.equal(first.ok, true);

		const foreign = "Meine eigene Notiz, nicht anfassen.";
		const withForeign = `${first.text}\n\n${foreign}\n`;
		const deletedText = withForeign.replace(/<!-- lh:entry q1 -->[\s\S]*?<!-- \/lh:entry -->/, "");
		assert.equal(deletedText.includes("<!-- lh:entry q1 -->"), false);

		const second = syncFormulaFile({
			text: deletedText,
			chatId: "c1",
			sheet: {
				...first.sheet,
				entries: [
					{ ...first.sheet.entries[0]!, frozen: "deleted", mark: "later", markedAt: 5000 },
					makeQuestion({ id: "q2", question: "Frage 2?" }),
				],
			},
			tree,
		});
		assert.equal(second.ok, true);
		assert.equal(second.text.includes("<!-- lh:entry q1 -->"), false);
		assert.equal(second.sheet.entries[0]?.frozen, "deleted");
		assert.ok(second.text.includes("<!-- lh:entry q2 -->"));
		assert.ok(second.text.includes(foreign));
	});

	// plan 051 part 1: a plan-049 record without the new fields renders and syncs exactly as before
	it("renders a plan-049 recipe record without new fields exactly as before", () => {
		const legacy: FormulaEntry = {
			id: "f1",
			nodeId: "sfb",
			title: "Ackermann-Formel",
			formulas: ["$k^T = e_n^T \\mathcal{C}^{-1} p(A)$"],
			steps: ["Steuerbarkeit prüfen", "Charakteristisches Polynom einsetzen"],
			example: { source: "06.02.2026, A4b", text: "System 2. Ordnung" },
			course: { file: "mitschrift_2.pdf", pages: "23–24" },
			exams: ["06.02.2026 A4b"],
		};
		assert.equal(
			renderFormulaEntry(legacy, "de"),
			[
				"#### Ackermann-Formel",
				"",
				"**Formeln:**",
				"- $k^T = e_n^T \\mathcal{C}^{-1} p(A)$",
				"",
				"**Rezept**",
				"1. Steuerbarkeit prüfen",
				"2. Charakteristisches Polynom einsetzen",
				"",
				"**Beispiel** (06.02.2026, A4b): System 2. Ordnung",
				"",
				"**Quelle:** mitschrift_2.pdf, S. 23–24",
				"",
				"**Kommt vor in:** 06.02.2026 A4b",
			].join("\n"),
		);
		assert.equal(
			renderFormulaEntry(legacy, "en"),
			[
				"#### Ackermann-Formel",
				"",
				"**Formulas:**",
				"- $k^T = e_n^T \\mathcal{C}^{-1} p(A)$",
				"",
				"**Recipe**",
				"1. Steuerbarkeit prüfen",
				"2. Charakteristisches Polynom einsetzen",
				"",
				"**Example** (06.02.2026, A4b): System 2. Ordnung",
				"",
				"**Source:** mitschrift_2.pdf, p. 23–24",
				"",
				"**Appears in:** 06.02.2026 A4b",
			].join("\n"),
		);
	});
});
