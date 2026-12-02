import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { condenseLessonRecordPlan, renderLessonRecord } from "../src/core/lesson-record.ts";
import { toLlmMessages, type LhMarkerMessage, type LhMessage } from "../src/core/native-messages.ts";

function perNodeSection(record: string): string {
	const start = record.indexOf("## The learner, per node");
	assert.notEqual(start, -1, "missing ## The learner, per node section");
	const nextHeading = record.indexOf("\n## ", start + 1);
	return nextHeading === -1 ? record.slice(start) : record.slice(start, nextHeading);
}

function buildRecord(opts: {
	unit2Heading?: string;
	unit2Nodes?: string[];
	currentUnitLine?: string | null;
	perNodeBody: string;
}): string {
	const unit2Heading = opts.unit2Heading ?? "Unit 2 · Core (current)";
	const unit2Nodes = opts.unit2Nodes ?? ["- [current] Node C (c)"];
	const lines = [
		"[LESSON RECORD] Header.",
		"",
		"## Plan",
		"Unit 1 · Basics (finished)",
		"- [visited] Node A (a)",
		"- [visited] Node B (b)",
		unit2Heading,
		...unit2Nodes,
		"## Current position",
	];
	if (opts.currentUnitLine !== null) {
		lines.push(opts.currentUnitLine ?? "Current unit: Unit 2 · Core");
	}
	lines.push(
		"## The learner, per node",
		opts.perNodeBody,
		"## Across the lesson",
		"Prefers derivations.",
		"## Commitments still owed",
		"none",
	);
	return lines.join("\n");
}

describe("condenseLessonRecordPlan — per-node focus (plan 035 part 2)", () => {
	// plan 035 part 2: a record with units u1 (a, b) and u2 (c), current unit 2 — c stays full, a keeps heading + Open points, b keeps heading only
	it("keeps current unit nodes full and condenses earlier-unit nodes to heading + Open points", () => {
		const record = buildRecord({
			perNodeBody: [
				"### Node A (a)",
				"Learned: understood A well.",
				"Errors corrected: fixed sign mistake in A.",
				"Open points: check boundary condition in A.",
				"### Node B (b)",
				"Learned: understood B completely.",
				"Errors corrected: fixed off-by-one in B.",
				"### Node C (c)",
				"Learned: started C.",
				"Errors corrected: clarified C definition.",
				"Open points: derive C formula.",
			].join("\n"),
		});

		const condensed = condenseLessonRecordPlan(record);
		assert.equal(
			perNodeSection(condensed),
			[
				"## The learner, per node",
				"### Node A (a)",
				"Open points: check boundary condition in A.",
				"### Node B (b)",
				"### Node C (c)",
				"Learned: started C.",
				"Errors corrected: clarified C definition.",
				"Open points: derive C formula.",
			].join("\n"),
		);
		assert.match(condensed, /## Across the lesson\nPrefers derivations\./);
		assert.match(condensed, /## Commitments still owed\nnone/);
	});

	// plan 035 part 2: current unit heading reading (finished) (recap cut) is still found and its node c stays full
	it("finds the current unit when its heading state is (finished) after a recap cut", () => {
		const record = buildRecord({
			unit2Heading: "Unit 2 · Core (finished)",
			perNodeBody: [
				"### Node A (a)",
				"Learned: understood A.",
				"Open points: review A.",
				"### Node C (c)",
				"Learned: understood C.",
				"Errors corrected: fixed C.",
				"Open points: polish C.",
			].join("\n"),
		});

		const condensed = condenseLessonRecordPlan(record);
		assert.equal(
			perNodeSection(condensed),
			[
				"## The learner, per node",
				"### Node A (a)",
				"Open points: review A.",
				"### Node C (c)",
				"Learned: understood C.",
				"Errors corrected: fixed C.",
				"Open points: polish C.",
			].join("\n"),
		);
	});

	// plan 035 part 2: unit heading with optional " — source: …" still matches the current unit label
	it("matches the current unit heading when followed by a source suffix", () => {
		const record = buildRecord({
			unit2Heading: "Unit 2 · Core (current) — source: lecture-2.pdf",
			perNodeBody: [
				"### Node A (a)",
				"Learned: understood A.",
				"### Node C (c)",
				"Learned: understood C.",
				"Open points: practice C.",
			].join("\n"),
		});

		const condensed = condenseLessonRecordPlan(record);
		assert.equal(
			perNodeSection(condensed),
			[
				"## The learner, per node",
				"### Node A (a)",
				"### Node C (c)",
				"Learned: understood C.",
				"Open points: practice C.",
			].join("\n"),
		);
	});

	// plan 035 part 2: a title with parentheses (Short-Time Fourier Transform (STFT) (stft)) in the current unit is kept full
	it("parses node titles containing parentheses via the trailing parenthesized id group", () => {
		const record = buildRecord({
			unit2Nodes: ["- [current] Short-Time Fourier Transform (STFT) (stft)"],
			perNodeBody: [
				"### Node A (a)",
				"Learned: understood A.",
				"Open points: revisit A.",
				"### Short-Time Fourier Transform (STFT) (stft)",
				"Learned: grasps windowing trade-off.",
				"Errors corrected: window length vs frequency resolution.",
				"Open points: compute spectrogram example.",
			].join("\n"),
		});

		const condensed = condenseLessonRecordPlan(record);
		assert.equal(
			perNodeSection(condensed),
			[
				"## The learner, per node",
				"### Node A (a)",
				"Open points: revisit A.",
				"### Short-Time Fourier Transform (STFT) (stft)",
				"Learned: grasps windowing trade-off.",
				"Errors corrected: window length vs frequency resolution.",
				"Open points: compute spectrogram example.",
			].join("\n"),
		);
	});

	// plan 035 part 2: multi-line Learned: before Open points: drops continuation lines; multi-line Open points: is kept whole
	it("drops continuation lines of Learned and Errors corrected while keeping multi-line Open points whole", () => {
		const record = buildRecord({
			perNodeBody: [
				"### Node A (a)",
				"Learned: line one of learned",
				"continuation line of learned",
				"Errors corrected: line one of errors",
				"continuation line of errors",
				"Open points: line one of open points",
				"continuation line of open points",
				"### Node C (c)",
				"Learned: current unit learned",
			].join("\n"),
		});

		const condensed = condenseLessonRecordPlan(record);
		assert.equal(
			perNodeSection(condensed),
			[
				"## The learner, per node",
				"### Node A (a)",
				"Open points: line one of open points",
				"continuation line of open points",
				"### Node C (c)",
				"Learned: current unit learned",
			].join("\n"),
		);
	});

	// plan 035 part 2: a ### (x) entry outside the plan counts as outside the unit and keeps open points only
	it("condenses a titleless ### (x) entry outside the plan to open points only", () => {
		const record = buildRecord({
			perNodeBody: [
				"### Node C (c)",
				"Learned: current unit C.",
				"### (x)",
				"Learned: taught before plan edit.",
				"Errors corrected: minor notation mix-up.",
				"Open points: verify x still applies.",
			].join("\n"),
		});

		const condensed = condenseLessonRecordPlan(record);
		assert.equal(
			perNodeSection(condensed),
			[
				"## The learner, per node",
				"### Node C (c)",
				"Learned: current unit C.",
				"### (x)",
				"Open points: verify x still applies.",
			].join("\n"),
		);
	});

	// plan 035 part 2: no Current unit: line leaves the section unchanged
	it("leaves the per-node section unchanged when Current unit: line is absent", () => {
		const record = buildRecord({
			currentUnitLine: null,
			perNodeBody: [
				"### Node A (a)",
				"Learned: understood A.",
				"Open points: check A.",
			].join("\n"),
		});

		assert.equal(perNodeSection(condenseLessonRecordPlan(record)), perNodeSection(record));
	});

	// plan 035 part 2: empty "Current unit: " (plan without units) leaves the section unchanged
	it("leaves the per-node section unchanged when Current unit: is empty", () => {
		const record = buildRecord({
			currentUnitLine: "Current unit: ",
			perNodeBody: [
				"### Node A (a)",
				"Learned: understood A.",
				"Open points: check A.",
			].join("\n"),
		});

		assert.equal(perNodeSection(condenseLessonRecordPlan(record)), perNodeSection(record));
	});

	// plan 035 part 2: when the Current unit label is not found in ## Plan, the section stays unchanged
	it("leaves the per-node section unchanged when the Current unit label is not found in ## Plan", () => {
		const record = buildRecord({
			currentUnitLine: "Current unit: Unit 9 · Missing",
			perNodeBody: [
				"### Node A (a)",
				"Learned: understood A.",
				"Open points: check A.",
			].join("\n"),
		});

		assert.equal(perNodeSection(condenseLessonRecordPlan(record)), perNodeSection(record));
	});

	// plan 035 part 2: condensing twice equals condensing once
	it("is idempotent", () => {
		const record = buildRecord({
			perNodeBody: [
				"### Node A (a)",
				"Learned: understood A.",
				"Errors corrected: fixed A.",
				"Open points: check A.",
				"### Node B (b)",
				"Learned: understood B.",
				"### Node C (c)",
				"Learned: understood C.",
				"Open points: check C.",
			].join("\n"),
		});

		const once = condenseLessonRecordPlan(record);
		const twice = condenseLessonRecordPlan(once);
		assert.equal(twice, once);
	});

	// plan 035 part 2: fixture shaped like the real record (28 nodes, 5 in the current unit) shrinks the section to at most half
	it("shrinks a 28-node record with 5 current-unit nodes to at most half the per-node section size", () => {
		const earlierNodeLines: string[] = [];
		const currentNodeLines: string[] = [];
		const perNodeEntries: string[] = [];

		for (let i = 1; i <= 23; i++) {
			const id = `n${i}`;
			earlierNodeLines.push(`- [visited] Topic ${i} (${id})`);
			perNodeEntries.push(
				`### Topic ${i} (${id})`,
				`Learned: Learner demonstrated solid understanding of topic ${i} across derivations and examples.`,
				`Errors corrected: Resolved confusion about assumptions and edge cases in topic ${i}.`,
				...(i % 3 === 0 ? [`Open points: Revisit application of topic ${i} later.`] : []),
			);
		}
		for (let i = 24; i <= 28; i++) {
			const id = `n${i}`;
			currentNodeLines.push(`- [${i === 24 ? "current" : "upcoming"}] Topic ${i} (${id})`);
			perNodeEntries.push(
				`### Topic ${i} (${id})`,
				`Learned: Initial intuition on topic ${i} established.`,
				`Errors corrected: Clarified terminology for topic ${i}.`,
				`Open points: Complete worked problem for topic ${i}.`,
			);
		}

		const record = [
			"[LESSON RECORD] Header.",
			"",
			"## Plan",
			"Unit 1 · Foundations (finished)",
			...earlierNodeLines,
			"Unit 2 · Current Unit (current)",
			...currentNodeLines,
			"## Current position",
			"Current unit: Unit 2 · Current Unit",
			"## The learner, per node",
			...perNodeEntries,
			"## Across the lesson",
			"Steady progress.",
			"## Commitments still owed",
			"none",
		].join("\n");

		const before = perNodeSection(record);
		const after = perNodeSection(condenseLessonRecordPlan(record));
		assert.ok(after.length <= before.length / 2, `expected ${after.length} <= ${before.length / 2}`);
	});

	// plan 035 part 2: renderLessonRecord does not change and renders full fields for earlier-unit nodes
	it("leaves renderLessonRecord full for all nodes", () => {
		const facts = [
			"## Plan",
			"Unit 1 · Basics (finished)",
			"- [visited] Node A (a)",
			"Unit 2 · Core (current)",
			"- [current] Node C (c)",
			"## Current position",
			"Current unit: Unit 2 · Core",
		].join("\n");
		const rendered = renderLessonRecord(facts, {
			learnerWide: "Prefers examples.",
			commitments: "",
			nodes: {
				a: { learned: "Full A learned.", errorsCorrected: "Full A error.", openPoints: "Open A." },
				c: { learned: "Full C learned.", errorsCorrected: "", openPoints: "" },
			},
		});

		assert.match(rendered, /### Node A \(a\)\nLearned: Full A learned\.\nErrors corrected: Full A error\.\nOpen points: Open A\./);
	});

	// plan 035 part 2: the unit's nodes run up to the next Unit heading — a later Unit 3 is outside the current unit and condensed
	it("stops the current unit's nodes at the next Unit heading", () => {
		const record = [
			"[LESSON RECORD] Header.",
			"## Plan",
			"Unit 1 · Basics (finished)",
			"- [visited] Node A (a)",
			"Unit 2 · Core (current)",
			"- [current] Node C (c)",
			"Unit 3 · Later (upcoming)",
			"- [upcoming] Node D (d)",
			"## Current position",
			"Current unit: Unit 2 · Core",
			"## The learner, per node",
			"### Node C (c)",
			"Learned: C.",
			"Open points: C open.",
			"### Node D (d)",
			"Learned: D.",
			"Errors corrected: D err.",
			"Open points: D open.",
			"## Across the lesson",
			"x",
		].join("\n");
		assert.equal(
			perNodeSection(condenseLessonRecordPlan(record)),
			[
				"## The learner, per node",
				"### Node C (c)",
				"Learned: C.",
				"Open points: C open.",
				"### Node D (d)",
				"Open points: D open.",
			].join("\n"),
		);
	});

	// plan 035 part 2: a heading without a title (### (id)) counts as outside the unit, even when the id is a current-unit node
	it("condenses a titleless ### (c) heading even when c is in the current unit", () => {
		const record = buildRecord({
			perNodeBody: ["### (c)", "Learned: L.", "Errors corrected: E.", "Open points: O."].join("\n"),
		});
		assert.equal(
			perNodeSection(condenseLessonRecordPlan(record)),
			["## The learner, per node", "### (c)", "Open points: O."].join("\n"),
		);
	});

	// plan 035 part 2: antigravityKeptTail condenses the per-node section in the agy byte budget
	it("budgets the condensed per-node section in antigravityKeptTail", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-per-node-"));
		process.env.LH_DATA_DIR = dir;
		const { antigravityKeptTail } = await import("../src/server/compaction.ts");
		const { agyKeepRecentBytes } = await import("../src/agent/antigravity/request.ts");
		const { ANTIGRAVITY_PROVIDER } = await import("../src/core/contracts/antigravity.ts");
		const entries: string[] = [];
		for (let i = 0; i < 200; i++) {
			entries.push(`### Old ${i} (o${i})`, `Learned: ${"k".repeat(300)}`, `Errors corrected: ${"e".repeat(300)}`);
		}
		const content = [
			"[LESSON RECORD] Header.",
			"## Plan",
			"Unit 1 · Foundations (finished)",
			...Array.from({ length: 200 }, (_, i) => `- [visited] Old ${i} (o${i})`),
			"Unit 2 · Core (current)",
			"- [current] Node C (c)",
			"## Current position",
			"Current unit: Unit 2 · Core",
			"## The learner, per node",
			...entries,
			"### Node C (c)",
			"Learned: C.",
		].join("\n");
		const kept = { id: "u1", role: "user", content: "go", timestamp: 2 } as LhMessage;
		const marker: LhMarkerMessage = {
			id: "lr1",
			role: "custom",
			customType: "lesson-record",
			content,
			display: true,
			details: { firstKeptMessageId: "u1" },
			timestamp: 1,
		};
		const instructions = "i".repeat(46 * 1024);
		const budget = antigravityKeptTail(ANTIGRAVITY_PROVIDER, instructions)!([marker, kept] as never)!.budget;
		assert.ok(Buffer.byteLength(content) > 100 * 1024);
		assert.ok(
			budget >= agyKeepRecentBytes(instructions, 0, 10 * 1024),
			`kept-tail budget ${budget} still counts the uncondensed per-node entries`,
		);
	});

	// plan 035 part 2: at replay (toLlmMessages), the lesson record's "## The learner, per node" section is condensed
	it("condenses the per-node section on lesson-record markers during toLlmMessages replay", () => {
		const content = buildRecord({
			perNodeBody: [
				"### Node A (a)",
				"Learned: understood A.",
				"Errors corrected: fixed A.",
				"Open points: check A.",
				"### Node C (c)",
				"Learned: understood C.",
				"Open points: check C.",
			].join("\n"),
		});
		const userMessage: LhMessage = {
			id: "u1",
			role: "user",
			content: "Continue.",
			timestamp: 2,
		};
		const marker: LhMarkerMessage = {
			id: "lr1",
			role: "custom",
			customType: "lesson-record",
			content,
			display: true,
			details: { firstKeptMessageId: "u1" },
			timestamp: 1,
		};

		const llm = toLlmMessages([marker, userMessage] as never);
		const headText = (llm[0] as { content: Array<{ type: string; text: string }> }).content[0]!.text;
		assert.equal(
			perNodeSection(headText),
			[
				"## The learner, per node",
				"### Node A (a)",
				"Open points: check A.",
				"### Node C (c)",
				"Learned: understood C.",
				"Open points: check C.",
			].join("\n"),
		);
	});
});
