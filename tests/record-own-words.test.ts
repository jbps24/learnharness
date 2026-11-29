import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { condenseLessonRecordPlan } from "../src/core/lesson-record.ts";

function extractPlanSection(record: string): string {
	const lines = record.split("\n");
	const start = lines.indexOf("## Plan");
	if (start === -1) return "";
	let end = lines.length;
	for (let i = start + 1; i < lines.length; i++) {
		if (lines[i]!.startsWith("## ")) {
			end = i;
			break;
		}
	}
	return lines.slice(start, end).join("\n");
}

describe("condenseLessonRecordPlan — own-words counting", () => {
	// plan 034 part 1: raw question lines (2 right, 1 wrong, 3 own words) produce "6 asked: 2 right, 1 wrong, 3 own words" and newest gap is the wrong one even when an own-words answer is newer
	it("counts own-words answers together and picks the wrong answer as newest gap", () => {
		const input = [
			"## Plan",
			"Unit 1 · Basics (current)",
			"- [current] Variables (n1)",
			'    · check — "Q1" — right',
			'    · check — "Q2" — wrong (picked "B")',
			'    · check — "Q3" — right',
			'    · check — "Q4" — own words, ungraded: "first explanation"',
			'    · check — "Q5" — own words, ungraded: "second explanation"',
			'    · check — "Q6" — own words, ungraded: "third explanation"',
			"## Current position",
			"Current unit: Unit 1 · Basics",
		].join("\n");

		const out = condenseLessonRecordPlan(input);
		assert.equal(
			out,
			[
				"## Plan",
				"Unit 1 · Basics (current)",
				"- [current] Variables (n1)",
				"    · 6 asked: 2 right, 1 wrong, 3 own words",
				'    · newest gap: check — "Q2" — wrong (picked "B")',
				"## Current position",
				"Current unit: Unit 1 · Basics",
			].join("\n"),
		);
	});

	// plan 034 part 1: newest gap is the newest answer whose category is neither right nor own words
	it("picks the newest graded miss (didn't know) over an older wrong and ignores newer own-words answers", () => {
		const input = [
			"## Plan",
			"- [current] Variables (n1)",
			'    · check — "Q1" — wrong (picked "A")',
			'    · check — "Q2" — didn\'t know',
			'    · check — "Q3" — own words, ungraded: "newer own words"',
		].join("\n");

		const out = condenseLessonRecordPlan(input);
		assert.equal(
			out,
			[
				"## Plan",
				"- [current] Variables (n1)",
				"    · 3 asked: 1 wrong, 1 didn't know, 1 own words",
				'    · newest gap: check — "Q2" — didn\'t know',
			].join("\n"),
		);
	});

	// plan 034 part 1: only own-words answers produce a counts line and no gap line
	it("produces a counts line and no gap line when a node has only own-words answers", () => {
		const input = [
			"## Plan",
			"- [visited] Loops (n1)",
			'    · check — "Explain for-loops" — own words, ungraded: "repeats a block"',
			'    · check — "Explain while-loops" — own words, ungraded: "runs while true"',
			'    · check — "Explain break" — own words, ungraded: "exits early"',
		].join("\n");

		const out = condenseLessonRecordPlan(input);
		assert.equal(
			out,
			[
				"## Plan",
				"- [visited] Loops (n1)",
				"    · 3 asked: 3 own words",
			].join("\n"),
		);
	});

	// plan 034 part 1: with no answer outside right and own words, there is no gap line
	it("produces no gap line when a node has only right and own-words answers", () => {
		const input = [
			"## Plan",
			"- [visited] Loops (n1)",
			'    · check — "Q1" — right',
			'    · check — "Q2" — own words, ungraded: "my explanation"',
			'    · check — "Q3" — right',
			'    · check — "Q4" — own words, ungraded: "another explanation"',
		].join("\n");

		const out = condenseLessonRecordPlan(input);
		assert.equal(
			out,
			[
				"## Plan",
				"- [visited] Loops (n1)",
				"    · 4 asked: 2 right, 2 own words",
			].join("\n"),
		);
	});

	// plan 034 part 1: already-condensed counts line with 3 own words, ungraded items (one quote containing ", 2 right") sums them into one N own words entry at the first position, keeping other entries and N asked unchanged
	it("normalizes an already-condensed counts line with quoted commas and digits", () => {
		const input = [
			"## Plan",
			"- [visited] Functions (n1)",
			'    · 7 asked: 1 right, 1 own words, ungraded: "alpha, 2 right", 1 wrong, 2 own words, ungraded: "beta", 2 own words, ungraded: "gamma"',
		].join("\n");

		const out = condenseLessonRecordPlan(input);
		assert.equal(
			out,
			[
				"## Plan",
				"- [visited] Functions (n1)",
				"    · 7 asked: 1 right, 5 own words, 1 wrong",
			].join("\n"),
		);
	});

	// plan 034 part 1: already-condensed newest gap line whose result starts with own words, ungraded: is dropped
	it("drops an already-condensed own-words gap line while keeping a graded gap line", () => {
		const input = [
			"## Plan",
			"- [visited] Functions (n1)",
			"    · 2 asked: 2 own words",
			'    · newest gap: check — "Q1" — own words, ungraded: "some answer"',
			"- [current] Scope (n2)",
			"    · 2 asked: 1 wrong, 1 own words",
			'    · newest gap: check — "Q2" — wrong (picked "C")',
		].join("\n");

		const out = condenseLessonRecordPlan(input);
		assert.equal(
			out,
			[
				"## Plan",
				"- [visited] Functions (n1)",
				"    · 2 asked: 2 own words",
				"- [current] Scope (n2)",
				"    · 2 asked: 1 wrong, 1 own words",
				'    · newest gap: check — "Q2" — wrong (picked "C")',
			].join("\n"),
		);
	});

	// plan 034 part 1: a malformed counts line is left unchanged
	it("leaves a malformed counts line unchanged", () => {
		const input = [
			"## Plan",
			"- [visited] Scope (n1)",
			'    · 3 asked: 1 right, 1 own words, ungraded: "unclosed quote',
		].join("\n");

		const out = condenseLessonRecordPlan(input);
		assert.equal(out, input);
	});

	// plan 034 part 1: condensing an already-condensed record again changes nothing
	it("is idempotent on both raw and legacy condensed records", () => {
		const raw = [
			"## Plan",
			"- [current] Variables (n1)",
			'    · check — "Q1" — right',
			'    · check — "Q2" — wrong (picked "B")',
			'    · check — "Q3" — own words, ungraded: "my answer"',
		].join("\n");
		const once = condenseLessonRecordPlan(raw);
		const twice = condenseLessonRecordPlan(once);
		assert.equal(twice, once);

		const legacy = [
			"## Plan",
			"- [visited] Functions (n1)",
			'    · 3 asked: 1 right, 2 own words, ungraded: "quoted, 1 wrong"',
			'    · newest gap: check — "Q" — own words, ungraded: "quoted"',
		].join("\n");
		const legacyOnce = condenseLessonRecordPlan(legacy);
		const legacyTwice = condenseLessonRecordPlan(legacyOnce);
		assert.equal(legacyTwice, legacyOnce);
	});

	// plan 034 part 1: no other section changes (header, current position, judgment)
	it("leaves all sections outside ## Plan unchanged", () => {
		const input = [
			"## Lesson record",
			"Header note.",
			"",
			"## Plan",
			"- [visited] Intro (n1)",
			'    · check — "Q1" — own words, ungraded: "answer"',
			"",
			"## Current position",
			"Current unit: Unit 1 · Intro",
			"",
			"## The learner, per node",
			"### Intro (n1)",
			"Learned: understood basics.",
			'    · check — "untouched" — own words, ungraded: "must stay"',
			"",
			"## Across the lesson",
			"Prefers concise examples.",
			"",
			"## Commitments still owed",
			"none",
		].join("\n");

		const out = condenseLessonRecordPlan(input);
		const expected = [
			"## Lesson record",
			"Header note.",
			"",
			"## Plan",
			"- [visited] Intro (n1)",
			"    · 1 asked: 1 own words",
			"",
			"## Current position",
			"Current unit: Unit 1 · Intro",
			"",
			"## The learner, per node",
			"### Intro (n1)",
			"Learned: understood basics.",
			'    · check — "untouched" — own words, ungraded: "must stay"',
			"",
			"## Across the lesson",
			"Prefers concise examples.",
			"",
			"## Commitments still owed",
			"none",
		].join("\n");
		assert.equal(out, expected);
	});

	// plan 034 part 1: fixture shaped like a real record (node with 41 answers, 38 own words) shrinks ## Plan at least threefold
	it("shrinks the ## Plan section at least threefold for a 41-answer node with 38 own-words answers", () => {
		const ownWordsLines = Array.from({ length: 38 }, (_, i) => {
			const n = i + 1;
			return `    · check — "Explain concept ${n} in your own words" — own words, ungraded: "The learner gave a detailed explanation number ${n} covering how the parts interact."`;
		});
		const input = [
			"## Lesson record",
			"",
			"## Plan",
			"Unit 1 · Core Concepts (current)",
			"- [current] Core Model (n1)",
			'    · check — "First check" — right',
			'    · check — "Second check" — wrong (picked "Option B")',
			'    · check — "Third check" — right',
			...ownWordsLines,
			"- [upcoming] Next Topic (n2)",
			"## Current position",
			"Current unit: Unit 1 · Core Concepts",
			"current node: Core Model (n1)",
			"## The learner, per node",
			"### Core Model (n1)",
			"Learned: solid intuition.",
		].join("\n");

		const out = condenseLessonRecordPlan(input);
		const planBefore = extractPlanSection(input);
		const planAfter = extractPlanSection(out);

		assert.ok(planAfter.includes("    · 41 asked: 2 right, 1 wrong, 38 own words"));
		assert.ok(planAfter.includes('    · newest gap: check — "Second check" — wrong (picked "Option B")'));
		assert.ok(
			planAfter.length * 3 <= planBefore.length,
			`expected at least 3x shrink: before=${planBefore.length}, after=${planAfter.length}`,
		);
	});
});
