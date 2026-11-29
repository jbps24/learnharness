import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { BreakDivider } from "../components/break-divider.tsx";

describe("BreakDivider error", () => {
	// plan 023 part 1: offered divider renders Short break? and no buttons and no error line
	it("renders Short break? with no buttons and no error line when offered", () => {
		const html = renderToStaticMarkup(
			<BreakDivider data={{ toolCallId: "c1", state: "offered", lengthMinutes: 10 }} />,
		);
		assert.ok(html.includes("Short break?"));
		assert.ok(!html.includes("<button"));
		assert.ok(!html.includes('data-testid="break-divider-error"'));
	});

	// plan 023 part 1: BreakDivider in taken state renders no error line
	it("renders no error line in taken state", () => {
		const html = renderToStaticMarkup(
			<BreakDivider data={{ toolCallId: "c1", state: "taken", takenAt: 1000, lengthMinutes: 10 }} />,
		);
		assert.ok(!html.includes('data-testid="break-divider-error"'));
	});
});
