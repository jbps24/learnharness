import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { digestOf } from "../src/core/course-notes.ts";
import {
	renderFormulaEntry,
	syncFormulaFile,
	type FormulaEntry,
	type FormulaSheet,
	type PlanTree,
} from "../src/core/index.ts";

function makeEntry(overrides: Partial<FormulaEntry> = {}): FormulaEntry {
	return {
		id: "f1",
		nodeId: "n1",
		title: "Rule",
		formulas: ["$a = b$"],
		steps: ["Step 1"],
		example: { source: "06.02.2026, A4b", text: "Example" },
		course: { file: "notes.pdf", pages: "23–24" },
		exams: ["06.02.2026 A4b"],
		...overrides,
	};
}

function makeSheet(overrides: Partial<FormulaSheet> = {}): FormulaSheet {
	return {
		path: "formulas.md",
		enabled: true,
		language: "de",
		started: true,
		nextId: 2,
		handled: [],
		entries: [],
		...overrides,
	};
}

function makeTree(): PlanTree {
	return {
		nodes: [{ id: "n1", title: "Topic 1" }],
		edges: [],
		version: 1,
	};
}

describe("formula-file format", () => {
	// plan 052 part 1: a formula without any $ that contains \, =, ^ or _ is trimmed and written as $<formula>$
	it("wraps bare LaTeX formulas containing \\, =, ^, or _ in $...$ after trimming", () => {
		const entry = makeEntry({
			formulas: [
				"  \\frac{a}{b}  ",
				" x = y ",
				"x^2 + 1",
				"a_n",
			],
		});
		const rendered = renderFormulaEntry(entry, "de");
		assert.match(rendered, /- \$\\frac\{a\}\{b\}\$/);
		assert.match(rendered, /- \$x = y\$/);
		assert.match(rendered, /- \$x\^2 \+ 1\$/);
		assert.match(rendered, /- \$a_n\$/);
	});

	// plan 052 part 1: every other formula stays as it is (one with $ is unchanged)
	it("leaves formulas that already contain $ unchanged", () => {
		const entry = makeEntry({
			formulas: [
				"$x = y$",
				"Use $a^2$ here",
				"$$\\alpha_1$$",
			],
		});
		const rendered = renderFormulaEntry(entry, "en");
		assert.match(rendered, /- \$x = y\$/);
		assert.match(rendered, /- Use \$a\^2\$ here/);
		assert.match(rendered, /- \$\$\\alpha_1\$\$/);
	});

	// plan 052 part 1: every other formula stays as it is (plain words are unchanged)
	it("leaves plain-word formulas without \\, =, ^, _ unchanged", () => {
		const entry = makeEntry({
			formulas: [
				"Area times height",
				"  No math symbols here  ",
			],
		});
		const rendered = renderFormulaEntry(entry, "en");
		assert.match(rendered, /- Area times height/);
		assert.match(rendered, /-   No math symbols here  /);
	});

	// plan 052 part 1: course.pages drops leading page label (S., Seite, Seiten, p., pp., page, pages, any case) before adding own label
	it("drops each leading page label form in any case before adding the own label", () => {
		const cases = [
			"S. 11–22",
			"s. 11–22",
			"Seite 11–22",
			"SEITE 11–22",
			"Seiten 11–22",
			"p. 11–22",
			"P. 11–22",
			"pp. 11–22",
			"PP. 11–22",
			"page 11–22",
			"Page 11–22",
			"pages 11–22",
			"PAGES 11–22",
		];
		for (const pages of cases) {
			const de = renderFormulaEntry(makeEntry({ course: { file: "notes.pdf", pages } }), "de");
			assert.match(de, /\*\*Quelle:\*\* notes\.pdf, S\. 11–22/, `de failed for ${pages}`);
			const en = renderFormulaEntry(makeEntry({ course: { file: "notes.pdf", pages } }), "en");
			assert.match(en, /\*\*Source:\*\* notes\.pdf, p\. 11–22/, `en failed for ${pages}`);
		}
	});

	// plan 052 part 1: course.pages drops repeated leading page labels
	it("drops repeated leading page labels", () => {
		const de = renderFormulaEntry(makeEntry({ course: { file: "notes.pdf", pages: "S. S. 11–22" } }), "de");
		assert.match(de, /\*\*Quelle:\*\* notes\.pdf, S\. 11–22/);

		const mixed = renderFormulaEntry(makeEntry({ course: { file: "notes.pdf", pages: "p. page 5–7" } }), "en");
		assert.match(mixed, /\*\*Source:\*\* notes\.pdf, p\. 5–7/);
	});

	// plan 052 part 1: if nothing is left in course.pages, only the file name is written
	it("writes only the file name when nothing is left after dropping leading page labels", () => {
		for (const pages of ["", "   ", "S.", "pp.  ", "Seite p."]) {
			const de = renderFormulaEntry(makeEntry({ course: { file: "notes.pdf", pages } }), "de");
			assert.match(de, /\*\*Quelle:\*\* notes\.pdf\n/, `de failed for ${JSON.stringify(pages)}`);
			const en = renderFormulaEntry(makeEntry({ course: { file: "notes.pdf", pages } }), "en");
			assert.match(en, /\*\*Source:\*\* notes\.pdf\n/, `en failed for ${JSON.stringify(pages)}`);
		}
	});

	// plan 052 part 1: syncFormulaFile rewrites unedited entries from the old renderer while leaving edited and deleted entries alone
	it("rewrites an unedited old-renderer entry on sync while keeping edited and deleted entries untouched", () => {
		const tree = makeTree();
		const oldBody1 = [
			"#### Rule 1",
			"",
			"**Formeln:**",
			"- x = y",
			"",
			"**Rezept**",
			"1. Step 1",
			"",
			"**Beispiel** (06.02.2026, A4b): Example",
			"",
			"**Quelle:** notes.pdf, S. S. 11–22",
			"",
			"**Kommt vor in:** 06.02.2026 A4b",
		].join("\n");

		const editedBody2 = [
			"#### Rule 2 (edited by owner)",
			"",
			"**Formeln:**",
			"- a = b",
			"",
			"**Rezept**",
			"1. Custom step",
			"",
			"**Beispiel** (06.02.2026, A4b): Example",
			"",
			"**Quelle:** notes.pdf, S. S. 3–4",
			"",
			"**Kommt vor in:** 06.02.2026 A4b",
		].join("\n");

		const e1: FormulaEntry = makeEntry({
			id: "f1",
			title: "Rule 1",
			formulas: ["x = y"],
			course: { file: "notes.pdf", pages: "S. 11–22" },
			written: digestOf(oldBody1.trimEnd()),
		});
		const e2: FormulaEntry = makeEntry({
			id: "f2",
			title: "Rule 2",
			formulas: ["a = b"],
			course: { file: "notes.pdf", pages: "S. 3–4" },
			written: "old-fp-2",
			frozen: "edited",
		});
		const e3: FormulaEntry = makeEntry({
			id: "f3",
			title: "Rule 3",
			formulas: ["c = d"],
			written: "old-fp-3",
			frozen: "deleted",
		});

		const text = [
			"<!-- lh:formulas c1 -->",
			"<!-- lh:topic n1 -->",
			"### Topic 1",
			"",
			"<!-- lh:entry f1 -->",
			oldBody1,
			"<!-- /lh:entry -->",
			"",
			"<!-- lh:entry f2 -->",
			editedBody2,
			"<!-- /lh:entry -->",
			"<!-- /lh:formulas c1 -->",
		].join("\n");

		const res = syncFormulaFile({
			text,
			chatId: "c1",
			sheet: makeSheet({ entries: [e1, e2, e3] }),
			tree,
		});
		assert.equal(res.ok, true);
		assert.ok(res.text.includes("- $x = y$"));
		assert.ok(res.text.includes("**Quelle:** notes.pdf, S. 11–22"));
		assert.equal(res.text.includes("S. S. 11–22"), false);
		assert.ok(res.text.includes(editedBody2));
		assert.equal(res.text.includes("<!-- lh:entry f3 -->"), false);
	});

	it("drops leading page labels written without a space before the number", () => {
		for (const pages of ["S.12", "p.12", "pp.12", "Seite12", "S. S.12"]) {
			const de = renderFormulaEntry(makeEntry({ course: { file: "notes.pdf", pages } }), "de");
			assert.match(de, /\*\*Quelle:\*\* notes\.pdf, S\. 12/, `de failed for ${pages}`);
			const en = renderFormulaEntry(makeEntry({ course: { file: "notes.pdf", pages } }), "en");
			assert.match(en, /\*\*Source:\*\* notes\.pdf, p\. 12/, `en failed for ${pages}`);
		}
	});
});
