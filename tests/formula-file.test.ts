import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { digestOf } from "../src/core/course-notes.ts";
import {
	hasFormulaBlock,
	renderFormulaEntry,
	syncFormulaFile,
	type FormulaEntry,
	type FormulaSheet,
	type PlanTree,
} from "../src/core/index.ts";

function makeEntry(overrides: Partial<FormulaEntry> = {}): FormulaEntry {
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

describe("formula-file", () => {
	// plan 049 part 1: renderFormulaEntry uses German/English labels, tutor line when course is absent, and omits formulas section when formulas is empty
	it("renders a formula entry in German, English, without course, and without formulas", () => {
		const entry = makeEntry();
		assert.equal(
			renderFormulaEntry(entry, "de"),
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
				"**Quelle:** mitschrift_2.pdf, S. 23–24",
				"",
				"**Kommt vor in:** 06.02.2026 A4b · 24.01.2024 A3",
			].join("\n"),
		);

		assert.equal(
			renderFormulaEntry(entry, "en"),
			[
				"#### Title",
				"",
				"**Formulas:**",
				"- $…$",
				"",
				"**Recipe**",
				"1. …",
				"",
				"**Example** (06.02.2026, A4b): …",
				"",
				"**Source:** mitschrift_2.pdf, p. 23–24",
				"",
				"**Appears in:** 06.02.2026 A4b · 24.01.2024 A3",
			].join("\n"),
		);

		const noCourse = makeEntry({ course: undefined });
		assert.match(renderFormulaEntry(noCourse, "de"), /\*\*Quelle:\*\* Weg des Tutors, nicht aus deinen Unterlagen/);
		assert.match(renderFormulaEntry(noCourse, "en"), /\*\*Source:\*\* Tutor's method, not from your course material/);

		const noFormulas = makeEntry({ formulas: [] });
		assert.equal(
			renderFormulaEntry(noFormulas, "de"),
			[
				"#### Title",
				"",
				"**Rezept**",
				"1. …",
				"",
				"**Beispiel** (06.02.2026, A4b): …",
				"",
				"**Quelle:** mitschrift_2.pdf, S. 23–24",
				"",
				"**Kommt vor in:** 06.02.2026 A4b · 24.01.2024 A3",
			].join("\n"),
		);
	});

	// plan 049 part 1: hasFormulaBlock returns true when either block comment of this chat is present and ignores other chats
	it("detects whether this chat's formula block comments are present", () => {
		assert.equal(hasFormulaBlock("", "c1"), false);
		assert.equal(hasFormulaBlock("<!-- lh:formulas c10 -->\n<!-- /lh:formulas c10 -->", "c1"), false);
		assert.equal(hasFormulaBlock("<!-- lh:formulas c1 -->", "c1"), true);
		assert.equal(hasFormulaBlock("<!-- /lh:formulas c1 -->", "c1"), true);
		assert.equal(hasFormulaBlock("<!-- lh:formulas c1 -->\n<!-- /lh:formulas c1 -->", "c1"), true);
	});

	// plan 049 part 1: empty text + one entry produces the exact German format, sets written via digestOf, and does not mutate inputs
	it("appends the German formula block to empty text and sets written without mutating inputs", () => {
		const entry = makeEntry();
		const sheet = makeSheet({ entries: [entry] });
		const tree = makeTree();
		const snapshot = structuredClone(sheet);

		const res = syncFormulaFile({ text: "", chatId: "CHAT_ID", sheet, tree });
		assert.equal(res.ok, true);
		assert.equal(
			res.text,
			[
				"<!-- lh:formulas CHAT_ID -->",
				"<!-- lh:unit u4 -->",
				"## Unit 4 · Zustandsraum",
				"",
				"<!-- lh:topic sfb -->",
				"### Zustandsregler: Eigenwertvorgabe, Ackermann",
				"",
				"<!-- lh:entry f1 -->",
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
				"**Quelle:** mitschrift_2.pdf, S. 23–24",
				"",
				"**Kommt vor in:** 06.02.2026 A4b · 24.01.2024 A3",
				"<!-- /lh:entry -->",
				"<!-- /lh:formulas CHAT_ID -->",
			].join("\n"),
		);
		assert.equal(res.sheet.entries[0]?.written, digestOf(renderFormulaEntry(entry, "de").trimEnd()));
		assert.deepEqual(sheet, snapshot);
	});

	// plan 049 part 1: started false appends with one blank line after existing text or uses an existing block if present
	it("appends block with one blank line after existing text when started is false, and reuses an existing block when present", () => {
		const entry = makeEntry();
		const tree = makeTree();

		const appended = syncFormulaFile({
			text: "# My Notes",
			chatId: "c1",
			sheet: makeSheet({ entries: [entry] }),
			tree,
		});
		assert.equal(appended.ok, true);
		assert.ok(appended.text.startsWith("# My Notes\n\n<!-- lh:formulas c1 -->\n"));

		const reused = syncFormulaFile({
			text: "Before\n\n<!-- lh:formulas c1 -->\n<!-- /lh:formulas c1 -->\n\nAfter\n",
			chatId: "c1",
			sheet: makeSheet({ started: false, entries: [entry] }),
			tree,
		});
		assert.equal(reused.ok, true);
		assert.ok(reused.text.startsWith("Before\n\n<!-- lh:formulas c1 -->\n"));
		assert.ok(reused.text.endsWith("<!-- /lh:formulas c1 -->\n\nAfter\n"));
	});

	// plan 049 part 1: existing notes before and after the block are byte-identical after insert and update
	it("preserves existing notes before and after the block byte-identically on insert and update", () => {
		const before = "# Header\n\nCustom intro line.\n\n";
		const after = "\n\n## Appendix\nKeep these bytes exact.\n";
		const initialText = `${before}<!-- lh:formulas c1 -->\n<!-- /lh:formulas c1 -->${after}`;
		const tree = makeTree();

		const entry1 = makeEntry({ exams: ["06.02.2026 A4b"] });
		const first = syncFormulaFile({
			text: initialText,
			chatId: "c1",
			sheet: makeSheet({ started: true, entries: [entry1] }),
			tree,
		});
		assert.equal(first.ok, true);
		assert.ok(first.text.startsWith(`${before}<!-- lh:formulas c1 -->`));
		assert.ok(first.text.endsWith(`<!-- /lh:formulas c1 -->${after}`));

		const updatedSheet: FormulaSheet = {
			...first.sheet,
			entries: [{ ...first.sheet.entries[0]!, exams: ["06.02.2026 A4b", "24.01.2024 A3"] }],
		};
		const second = syncFormulaFile({
			text: first.text,
			chatId: "c1",
			sheet: updatedSheet,
			tree,
		});
		assert.equal(second.ok, true);
		assert.ok(second.text.startsWith(`${before}<!-- lh:formulas c1 -->`));
		assert.ok(second.text.endsWith(`<!-- /lh:formulas c1 -->${after}`));
	});

	// plan 049 part 1: insert position follows tree.units and tree.nodes order, plans without units have no unit headings, and unknown topics/units rank last
	it("orders entries by plan units and nodes across separate syncs, omits unit headings without units, and places unknown topics/units last", () => {
		const tree = makeTree({
			nodes: [
				{ id: "n1", title: "Topic 1" },
				{ id: "n2", title: "Topic 2" },
				{ id: "n3", title: "Topic 3" },
			],
			units: [
				{ id: "u1", title: "Unit 1", nodeIds: ["n1", "n2"] },
				{ id: "u2", title: "Unit 2", nodeIds: ["n3"] },
			],
		});

		const e3 = makeEntry({ id: "f3", nodeId: "n3", title: "Entry 3" });
		const e1 = makeEntry({ id: "f1", nodeId: "n1", title: "Entry 1" });
		const e2 = makeEntry({ id: "f2", nodeId: "n2", title: "Entry 2" });
		const eUnknown = makeEntry({ id: "f4", nodeId: "unknown-node", title: "Unknown Entry" });

		const s1 = syncFormulaFile({ text: "", chatId: "c1", sheet: makeSheet({ entries: [e3] }), tree });
		assert.equal(s1.ok, true);

		const s2 = syncFormulaFile({
			text: s1.text,
			chatId: "c1",
			sheet: { ...s1.sheet, started: true, entries: [...s1.sheet.entries, e1] },
			tree,
		});
		assert.equal(s2.ok, true);

		const s3 = syncFormulaFile({
			text: s2.text,
			chatId: "c1",
			sheet: { ...s2.sheet, entries: [...s2.sheet.entries, e2] },
			tree,
		});
		assert.equal(s3.ok, true);

		const s4 = syncFormulaFile({
			text: s3.text,
			chatId: "c1",
			sheet: { ...s3.sheet, entries: [...s3.sheet.entries, eUnknown] },
			tree,
		});
		assert.equal(s4.ok, true);

		const idxU1 = s4.text.indexOf("<!-- lh:unit u1 -->");
		const idxT1 = s4.text.indexOf("<!-- lh:topic n1 -->");
		const idxT2 = s4.text.indexOf("<!-- lh:topic n2 -->");
		const idxU2 = s4.text.indexOf("<!-- lh:unit u2 -->");
		const idxT3 = s4.text.indexOf("<!-- lh:topic n3 -->");
		const idxUnknown = s4.text.indexOf("<!-- lh:entry f4 -->");
		assert.ok(idxU1 !== -1 && idxT1 > idxU1 && idxT2 > idxT1 && idxU2 > idxT2 && idxT3 > idxU2 && idxUnknown > idxT3);

		const unitlessTree = makeTree({
			nodes: [
				{ id: "n1", title: "Topic 1" },
				{ id: "n2", title: "Topic 2" },
			],
			units: undefined,
		});
		const unitless = syncFormulaFile({
			text: "",
			chatId: "c1",
			sheet: makeSheet({ entries: [e2, e1] }),
			tree: unitlessTree,
		});
		assert.equal(unitless.ok, true);
		assert.equal(unitless.text.includes("<!-- lh:unit"), false);
		assert.ok(unitless.text.indexOf("<!-- lh:topic n1 -->") < unitless.text.indexOf("<!-- lh:topic n2 -->"));
	});

	// plan 049 part 1: a new topic goes before the first later topic of its unit; a second entry goes after the topic's last entry
	it("inserts an earlier topic before a later topic in the same unit and a second entry after the topic's last entry", () => {
		const tree = makeTree({
			nodes: [
				{ id: "n1", title: "Topic 1" },
				{ id: "n2", title: "Topic 2" },
			],
			units: [{ id: "u1", title: "Unit 1", nodeIds: ["n1", "n2"] }],
		});
		const e2 = makeEntry({ id: "f2", nodeId: "n2", title: "Entry 2" });
		const e1 = makeEntry({ id: "f1", nodeId: "n1", title: "Entry 1" });
		const e3 = makeEntry({ id: "f3", nodeId: "n1", title: "Entry 3" });

		const s1 = syncFormulaFile({ text: "", chatId: "c1", sheet: makeSheet({ entries: [e2] }), tree });
		assert.equal(s1.ok, true);
		const s2 = syncFormulaFile({
			text: s1.text,
			chatId: "c1",
			sheet: { ...s1.sheet, started: true, entries: [...s1.sheet.entries, e1] },
			tree,
		});
		assert.equal(s2.ok, true);
		assert.equal(s2.text.match(/<!-- lh:unit u1 -->/g)?.length, 1);
		assert.ok(s2.text.indexOf("<!-- lh:topic n1 -->") < s2.text.indexOf("<!-- lh:topic n2 -->"));
		assert.ok(s2.text.indexOf("<!-- lh:entry f1 -->") < s2.text.indexOf("<!-- lh:topic n2 -->"));

		const s3 = syncFormulaFile({
			text: s2.text,
			chatId: "c1",
			sheet: { ...s2.sheet, entries: [...s2.sheet.entries, e3] },
			tree,
		});
		assert.equal(s3.ok, true);
		assert.equal(s3.text.match(/<!-- lh:topic n1 -->/g)?.length, 1);
		const iF1 = s3.text.indexOf("<!-- lh:entry f1 -->");
		const iF3 = s3.text.indexOf("<!-- lh:entry f3 -->");
		const iT2 = s3.text.indexOf("<!-- lh:topic n2 -->");
		assert.ok(iF1 !== -1 && iF3 > iF1 && iF3 < iT2);
		assert.ok(iT2 < s3.text.indexOf("<!-- lh:entry f2 -->"));
	});

	// plan 049 part 1: an entry that is already frozen "edited" is left alone in later syncs
	it("leaves an entry frozen as edited untouched in later syncs", () => {
		const tree = makeTree();
		const first = syncFormulaFile({
			text: "",
			chatId: "c1",
			sheet: makeSheet({ entries: [makeEntry({ exams: ["06.02.2026 A4b"] })] }),
			tree,
		});
		assert.equal(first.ok, true);
		const editedText = first.text.replace("#### Title", "#### Owner Edited Title");
		const afterEdit = syncFormulaFile({
			text: editedText,
			chatId: "c1",
			sheet: { ...first.sheet, started: true },
			tree,
		});
		assert.equal(afterEdit.ok, true);
		assert.equal(afterEdit.sheet.entries[0]?.frozen, "edited");

		const later = syncFormulaFile({
			text: afterEdit.text,
			chatId: "c1",
			sheet: {
				...afterEdit.sheet,
				entries: [{ ...afterEdit.sheet.entries[0]!, title: "Another Title", exams: ["01.07.2025 A1"] }],
			},
			tree,
		});
		assert.equal(later.ok, true);
		assert.equal(later.sheet.entries[0]?.frozen, "edited");
		assert.equal(later.text, afterEdit.text);
		assert.ok(later.text.includes("#### Owner Edited Title"));
	});

	// plan 049 part 1: existing headings are never moved, renamed, or removed
	it("never moves, renames, or removes existing headings", () => {
		const tree = makeTree({
			nodes: [
				{ id: "n1", title: "New Title 1" },
				{ id: "n2", title: "New Title 2" },
			],
			units: [{ id: "u1", title: "New Unit Title", nodeIds: ["n1", "n2"] }],
		});
		const existing = [
			"<!-- lh:formulas c1 -->",
			"<!-- lh:unit u1 -->",
			"## Owner Custom Unit Name",
			"",
			"<!-- lh:topic n2 -->",
			"### Owner Topic 2",
			"",
			"<!-- lh:topic n1 -->",
			"### Owner Topic 1",
			"<!-- /lh:formulas c1 -->",
		].join("\n");

		const res = syncFormulaFile({
			text: existing,
			chatId: "c1",
			sheet: makeSheet({ started: true, entries: [makeEntry({ id: "f1", nodeId: "n1" })] }),
			tree,
		});
		assert.equal(res.ok, true);
		assert.ok(res.text.includes("## Owner Custom Unit Name"));
		assert.ok(res.text.includes("### Owner Topic 2"));
		assert.ok(res.text.includes("### Owner Topic 1"));
		assert.ok(res.text.indexOf("<!-- lh:topic n2 -->") < res.text.indexOf("<!-- lh:topic n1 -->"));
	});

	// plan 049 part 1: free text typed between two entries survives an insert into the same topic
	it("preserves owner free text between entries when inserting into the same topic", () => {
		const tree = makeTree();
		const e1 = makeEntry({ id: "f1", nodeId: "sfb", title: "First" });
		const e2 = makeEntry({ id: "f2", nodeId: "sfb", title: "Second" });
		const e3 = makeEntry({ id: "f3", nodeId: "sfb", title: "Third" });

		const body1 = renderFormulaEntry(e1, "de");
		const body2 = renderFormulaEntry(e2, "de");
		const initial = [
			"<!-- lh:formulas c1 -->",
			"<!-- lh:unit u4 -->",
			"## Unit 4 · Zustandsraum",
			"",
			"<!-- lh:topic sfb -->",
			"### Zustandsregler: Eigenwertvorgabe, Ackermann",
			"",
			"<!-- lh:entry f1 -->",
			body1,
			"<!-- /lh:entry -->",
			"",
			"Owner note between entries.",
			"",
			"<!-- lh:entry f2 -->",
			body2,
			"<!-- /lh:entry -->",
			"<!-- /lh:formulas c1 -->",
		].join("\n");

		const res = syncFormulaFile({
			text: initial,
			chatId: "c1",
			sheet: makeSheet({
				started: true,
				entries: [
					{ ...e1, written: digestOf(body1.trimEnd()) },
					{ ...e2, written: digestOf(body2.trimEnd()) },
					e3,
				],
			}),
			tree,
		});
		assert.equal(res.ok, true);
		assert.ok(res.text.includes("Owner note between entries."));
		assert.ok(res.text.indexOf("<!-- lh:entry f2 -->") < res.text.indexOf("<!-- lh:entry f3 -->"));
	});

	// plan 049 part 1: per-entry state transitions for update in place, frozen edited, and frozen deleted
	it("updates an unedited entry in place when exams change, freezes edited entries, and keeps deleted entries deleted", () => {
		const tree = makeTree();
		const entry = makeEntry({ id: "f1", exams: ["06.02.2026 A4b"] });
		const first = syncFormulaFile({
			text: "",
			chatId: "c1",
			sheet: makeSheet({ entries: [entry] }),
			tree,
		});
		assert.equal(first.ok, true);

		// Update in place
		const withNewExam = syncFormulaFile({
			text: first.text,
			chatId: "c1",
			sheet: {
				...first.sheet,
				started: true,
				entries: [{ ...first.sheet.entries[0]!, exams: ["06.02.2026 A4b", "24.01.2024 A3"] }],
			},
			tree,
		});
		assert.equal(withNewExam.ok, true);
		assert.ok(withNewExam.text.includes("06.02.2026 A4b · 24.01.2024 A3"));
		assert.notEqual(withNewExam.sheet.entries[0]?.written, first.sheet.entries[0]?.written);
		assert.equal(withNewExam.sheet.entries[0]?.frozen, undefined);

		// Owner edits the entry -> becomes frozen: "edited" and owner text is kept
		const editedText = withNewExam.text.replace("#### Title", "#### Owner Edited Title");
		const afterEdit = syncFormulaFile({
			text: editedText,
			chatId: "c1",
			sheet: {
				...withNewExam.sheet,
				entries: [{ ...withNewExam.sheet.entries[0]!, exams: ["06.02.2026 A4b", "24.01.2024 A3", "01.07.2025 A1"] }],
			},
			tree,
		});
		assert.equal(afterEdit.ok, true);
		assert.equal(afterEdit.sheet.entries[0]?.frozen, "edited");
		assert.ok(afterEdit.text.includes("#### Owner Edited Title"));
		assert.equal(afterEdit.text.includes("01.07.2025 A1"), false);

		// Owner deletes the entry -> becomes frozen: "deleted" and does not return on next sync
		const deletedText = [
			"<!-- lh:formulas c1 -->",
			"<!-- lh:unit u4 -->",
			"## Unit 4 · Zustandsraum",
			"",
			"<!-- lh:topic sfb -->",
			"### Zustandsregler: Eigenwertvorgabe, Ackermann",
			"<!-- /lh:formulas c1 -->",
		].join("\n");
		const afterDelete = syncFormulaFile({
			text: deletedText,
			chatId: "c1",
			sheet: withNewExam.sheet,
			tree,
		});
		assert.equal(afterDelete.ok, true);
		assert.equal(afterDelete.sheet.entries[0]?.frozen, "deleted");

		const nextSync = syncFormulaFile({
			text: afterDelete.text,
			chatId: "c1",
			sheet: afterDelete.sheet,
			tree,
		});
		assert.equal(nextSync.ok, true);
		assert.equal(nextSync.text.includes("<!-- lh:entry f1 -->"), false);
	});

	// plan 049 part 1: comment present with text equal to render sets written without doubling
	it("adopts an existing entry with written unset and identical text without doubling it", () => {
		const tree = makeTree();
		const entry = makeEntry();
		const body = renderFormulaEntry(entry, "de");
		const existing = [
			"<!-- lh:formulas c1 -->",
			"<!-- lh:unit u4 -->",
			"## Unit 4 · Zustandsraum",
			"",
			"<!-- lh:topic sfb -->",
			"### Zustandsregler: Eigenwertvorgabe, Ackermann",
			"",
			"<!-- lh:entry f1 -->",
			body,
			"<!-- /lh:entry -->",
			"<!-- /lh:formulas c1 -->",
		].join("\n");

		const res = syncFormulaFile({
			text: existing,
			chatId: "c1",
			sheet: makeSheet({ started: true, entries: [entry] }),
			tree,
		});
		assert.equal(res.ok, true);
		assert.equal(res.text, existing);
		assert.equal(res.sheet.entries[0]?.written, digestOf(body.trimEnd()));
		assert.equal(res.text.match(/<!-- lh:entry f1 -->/g)?.length, 1);
	});

	// plan 049 part 1: ok: false for started true with missing block, missing/doubled/misordered block comments, unclosed entry, or duplicate entry id
	it("returns ok: false on missing, incomplete, doubled, or misordered block or entry comments and duplicate entry ids", () => {
		const tree = makeTree();
		const sheet = makeSheet({ started: true, entries: [makeEntry()] });

		const invalidTexts = [
			"plain notes without block",
			"<!-- lh:formulas c1 -->\nmissing end",
			"missing start\n<!-- /lh:formulas c1 -->",
			"<!-- lh:formulas c1 -->\n<!-- lh:formulas c1 -->\n<!-- /lh:formulas c1 -->",
			"<!-- lh:formulas c1 -->\n<!-- /lh:formulas c1 -->\n<!-- /lh:formulas c1 -->",
			"<!-- /lh:formulas c1 -->\n<!-- lh:formulas c1 -->",
			"<!-- lh:formulas c1 -->\n<!-- lh:entry f1 -->\n#### Title\n<!-- /lh:formulas c1 -->",
			[
				"<!-- lh:formulas c1 -->",
				"<!-- lh:entry f1 -->",
				"#### A",
				"<!-- /lh:entry -->",
				"<!-- lh:entry f1 -->",
				"#### B",
				"<!-- /lh:entry -->",
				"<!-- /lh:formulas c1 -->",
			].join("\n"),
		];

		for (const text of invalidTexts) {
			assert.deepEqual(syncFormulaFile({ text, chatId: "c1", sheet, tree }), { ok: false });
		}
	});

	// plan 049 part 1: two chats in one file leave the foreign block byte-identical and ignore its comments
	it("leaves another chat's block byte-identical and ignores foreign comments inside it", () => {
		const tree = makeTree();
		const foreignBlock = [
			"<!-- lh:formulas c2 -->",
			"<!-- lh:unit u4 -->",
			"## Foreign Unit",
			"<!-- lh:entry f1 -->",
			"Foreign content",
			"<!-- /lh:entry -->",
			"<!-- /lh:formulas c2 -->",
		].join("\n");
		const text = `${foreignBlock}\n\n<!-- lh:formulas c1 -->\n<!-- /lh:formulas c1 -->\n`;

		const res = syncFormulaFile({
			text,
			chatId: "c1",
			sheet: makeSheet({ started: true, entries: [makeEntry({ id: "f1" })] }),
			tree,
		});
		assert.equal(res.ok, true);
		assert.ok(res.text.startsWith(`${foreignBlock}\n\n<!-- lh:formulas c1 -->\n`));
	});

	// plan 049 part 1: CRLF files get CRLF in inserted text and normalize CRLF to LF when computing fingerprint
	it("preserves CRLF line endings on insert and does not treat CRLF untouched entries as edited", () => {
		const tree = makeTree();
		const entry = makeEntry();
		const initial = "Notes\r\n\r\n<!-- lh:formulas c1 -->\r\n<!-- /lh:formulas c1 -->\r\n";

		const first = syncFormulaFile({
			text: initial,
			chatId: "c1",
			sheet: makeSheet({ started: true, entries: [entry] }),
			tree,
		});
		assert.equal(first.ok, true);
		assert.equal(first.text.replace(/\r\n/g, "").includes("\n"), false);

		const second = syncFormulaFile({
			text: first.text,
			chatId: "c1",
			sheet: first.sheet,
			tree,
		});
		assert.equal(second.ok, true);
		assert.equal(second.sheet.entries[0]?.frozen, undefined);
		assert.equal(second.text, first.text);
	});

	// plan 049 part 1: nothing to change returns text identical to input
	it("returns identical text on a second sync with no changes", () => {
		const tree = makeTree();
		const first = syncFormulaFile({
			text: "",
			chatId: "c1",
			sheet: makeSheet({ entries: [makeEntry()] }),
			tree,
		});
		assert.equal(first.ok, true);

		const second = syncFormulaFile({
			text: first.text,
			chatId: "c1",
			sheet: { ...first.sheet, started: true },
			tree,
		});
		assert.equal(second.ok, true);
		assert.equal(second.text, first.text);
	});

	// plan 049 part 1: an entry frozen as edited is not overwritten even if file text matches written or removed
	it("does not overwrite or re-freeze an entry already frozen as edited", () => {
		const tree = makeTree();
		const first = syncFormulaFile({
			text: "",
			chatId: "c1",
			sheet: makeSheet({ entries: [makeEntry()] }),
			tree,
		});
		assert.equal(first.ok, true);

		const editedText = first.text.replace("#### Title", "#### Owner Edited Title");
		const afterEdit = syncFormulaFile({
			text: editedText,
			chatId: "c1",
			sheet: { ...first.sheet, started: true },
			tree,
		});
		assert.equal(afterEdit.ok, true);
		assert.equal(afterEdit.sheet.entries[0]?.frozen, "edited");

		const updatedEntry = { ...afterEdit.sheet.entries[0]!, title: "Updated Title" };
		const revertedFileSync = syncFormulaFile({
			text: first.text,
			chatId: "c1",
			sheet: { ...afterEdit.sheet, entries: [updatedEntry] },
			tree,
		});
		assert.equal(revertedFileSync.ok, true);
		assert.equal(revertedFileSync.text, first.text);
		assert.equal(revertedFileSync.sheet.entries[0]?.frozen, "edited");
		assert.equal(revertedFileSync.sheet.entries[0]?.written, first.sheet.entries[0]?.written);

		const removedFileSync = syncFormulaFile({
			text: "<!-- lh:formulas c1 -->\n<!-- /lh:formulas c1 -->",
			chatId: "c1",
			sheet: { ...afterEdit.sheet, entries: [updatedEntry] },
			tree,
		});
		assert.equal(removedFileSync.ok, true);
		assert.equal(removedFileSync.sheet.entries[0]?.frozen, "edited");
	});
});
