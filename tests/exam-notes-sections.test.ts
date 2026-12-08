import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { examNotesSections } from "../components/exam-notes-sections.ts";

describe("examNotesSections", () => {
	// plan 052 part 2: empty text returns no sections
	it("returns no sections for empty, whitespace-only, or marker-only text", () => {
		assert.deepEqual(examNotesSections(""), []);
		assert.deepEqual(examNotesSections("   \n\n  \n"), []);
		assert.deepEqual(examNotesSections("<!-- lh:formulas c1 -->\n<!-- /lh:formulas c1 -->\n"), []);
	});

	// plan 052 part 2: drops lines that hold only an lh: or /lh: comment
	it("drops lines holding only an lh: or /lh: comment", () => {
		const md = [
			"<!-- lh:formulas c1 -->",
			"<!-- lh:unit u1 -->",
			"## Unit 1",
			"",
			"<!-- lh:topic n1 -->",
			"### Topic A",
			"",
			"<!-- lh:entry f1 -->",
			"#### Recipe",
			"Body line",
			"<!-- /lh:entry -->",
			"<!-- lh:questions n1 -->",
			"<!-- /lh:formulas c1 -->",
		].join("\n");

		const sections = examNotesSections(md);
		assert.equal(sections.length, 2);
		for (const section of sections) {
			assert.doesNotMatch(section.markdown, /<!--\s*\/?lh:/);
		}
		assert.match(sections[1]!.markdown, /#### Recipe/);
		assert.match(sections[1]!.markdown, /Body line/);
	});

	// plan 052 part 2: keeps other HTML comments and the learner's own text
	it("keeps non-lh HTML comments and the learner's own text", () => {
		const md = [
			"# My Exam Sheet",
			"",
			"<!-- remember to check units -->",
			"My custom note at the top.",
			"",
			"## Linear Algebra",
			"",
			"<!-- user comment inside section -->",
			"Own derivation here.",
		].join("\n");

		const sections = examNotesSections(md);
		assert.equal(sections.length, 2);
		assert.match(sections[0]!.markdown, /# My Exam Sheet/);
		assert.match(sections[0]!.markdown, /<!-- remember to check units -->/);
		assert.match(sections[0]!.markdown, /My custom note at the top\./);
		assert.match(sections[1]!.markdown, /<!-- user comment inside section -->/);
		assert.match(sections[1]!.markdown, /Own derivation here\./);
	});

	// plan 052 part 2: splits at ## and ### headings in file order and keeps text before the first heading
	it("splits at ## and ### headings in file order, keeping pre-heading text and #### inside", () => {
		const md = [
			"Intro before any heading.",
			"",
			"## Unit 1",
			"",
			"Unit intro.",
			"",
			"### Topic A",
			"",
			"#### Entry 1",
			"",
			"Details.",
			"",
			"## Unit 2",
			"",
			"More details.",
		].join("\n");

		const sections = examNotesSections(md);
		assert.equal(sections.length, 4);
		assert.equal(sections[0]!.heading, undefined);
		assert.equal(sections[0]!.level, undefined);
		assert.match(sections[0]!.markdown, /Intro before any heading\./);

		assert.equal(sections[1]!.heading, "Unit 1");
		assert.equal(sections[1]!.level, 2);
		assert.match(sections[1]!.markdown, /^## Unit 1/);

		assert.equal(sections[2]!.heading, "Topic A");
		assert.equal(sections[2]!.level, 3);
		assert.match(sections[2]!.markdown, /#### Entry 1/);

		assert.equal(sections[3]!.heading, "Unit 2");
		assert.equal(sections[3]!.level, 2);
		assert.equal(new Set(sections.map((s) => s.id)).size, 4);
	});

	// plan 052 part 2: headings in a code fence do not split
	it("does not split on ## or ### headings inside backtick or tilde code fences", () => {
		const md = [
			"## Code Examples",
			"",
			"```markdown",
			"## Not a section",
			"### Also not a section",
			"```",
			"",
			"~~~",
			"## Tilde fenced heading",
			"~~~",
			"",
			"## Real Next Section",
		].join("\n");

		const sections = examNotesSections(md);
		assert.equal(sections.length, 2);
		assert.equal(sections[0]!.heading, "Code Examples");
		assert.match(sections[0]!.markdown, /## Not a section/);
		assert.match(sections[0]!.markdown, /### Also not a section/);
		assert.match(sections[0]!.markdown, /## Tilde fenced heading/);
		assert.equal(sections[1]!.heading, "Real Next Section");
	});

	// plan 052 part 2: headings inside $$ blocks do not split
	it("does not split on ## or ### lines inside $$ math blocks", () => {
		const md = [
			"## Math Section",
			"",
			"$$",
			"## Not a heading in math",
			"$$",
			"",
			"### After Math",
		].join("\n");

		const sections = examNotesSections(md);
		assert.equal(sections.length, 2);
		assert.equal(sections[0]!.heading, "Math Section");
		assert.match(sections[0]!.markdown, /## Not a heading in math/);
		assert.equal(sections[1]!.heading, "After Math");
	});

	// plan 052 part 2: handles CRLF line endings
	it("handles CRLF line endings", () => {
		const md = [
			"<!-- lh:formulas c1 -->",
			"## Unit CRLF",
			"",
			"### Topic CRLF",
			"Line one.",
			"<!-- /lh:formulas c1 -->",
		].join("\r\n");

		const sections = examNotesSections(md);
		assert.equal(sections.length, 2);
		assert.equal(sections[0]!.heading, "Unit CRLF");
		assert.equal(sections[1]!.heading, "Topic CRLF");
		assert.doesNotMatch(sections[0]!.markdown, /lh:formulas/);
		assert.doesNotMatch(sections[1]!.markdown, /\/lh:formulas/);
	});
});
