import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { effectivePromptSegments, listSourceSegments } from "../src/agent/prompt-segments.ts";
import { composeInstructions } from "../src/agent/teacher-agent.ts";

describe("passes prompt fragment", () => {
	// plan 024 part 3: 15-passes.md is listed in teacher source segments and not in prober or practice
	it("lists teacher/15-passes.md in teacher source segments and not in prober or practice", () => {
		const teacherPaths = listSourceSegments("teacher").map((s) => s.path);
		const proberPaths = listSourceSegments("prober").map((s) => s.path);
		const practicePaths = listSourceSegments("practice").map((s) => s.path);

		assert.ok(teacherPaths.includes("teacher/15-passes.md"));
		assert.ok(!proberPaths.includes("teacher/15-passes.md"));
		assert.ok(!practicePaths.includes("teacher/15-passes.md"));
	});

	// plan 024 part 3: 15-passes.md composes into teacher instructions and not into practice or prober instructions
	it("composes 15-passes.md into teacher instructions and not into practice or prober instructions", () => {
		const segment = effectivePromptSegments("teacher", {}).find((s) => s.path === "teacher/15-passes.md");
		assert.ok(segment, "teacher/15-passes.md segment must exist");
		const text = segment.sourceText.trim();
		assert.ok(text.length > 0, "teacher/15-passes.md must be non-empty");

		assert.ok(composeInstructions("teacher").includes(text));
		assert.ok(!composeInstructions("practice").includes(text));
		assert.ok(!composeInstructions("prober").includes(text));
	});
});
