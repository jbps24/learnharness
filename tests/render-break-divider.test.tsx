import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { BreakDivider } from "../components/break-divider.tsx";

describe("BreakDivider", () => {
	// plan 023 part 1: offered divider renders Short break? and no buttons and no error line
	it("renders Short break? without buttons or error line when offered", () => {
		const html = renderToStaticMarkup(
			<BreakDivider data={{ toolCallId: "c1", state: "offered", lengthMinutes: 10 }} />,
		);
		assert.match(html, /data-testid="break-divider"/);
		assert.ok(html.includes("Short break?"));
		assert.ok(!html.includes("<button"));
		assert.ok(!html.includes('data-testid="break-divider-error"'));
	});

	// plan 002 part 6: skipped chip renders Break skipped and hides buttons
	it("renders Break skipped without buttons when skipped", () => {
		const html = renderToStaticMarkup(
			<BreakDivider data={{ toolCallId: "c1", state: "skipped" }} />,
		);
		assert.match(html, /data-testid="break-divider"/);
		assert.ok(html.includes("Break skipped"));
		assert.ok(!html.includes("<button"));
	});

	// plan 002 part 6: taken chip renders On break and hides buttons
	it("renders On break without buttons when taken", () => {
		const html = renderToStaticMarkup(
			<BreakDivider data={{ toolCallId: "c1", state: "taken", takenAt: 1000, lengthMinutes: 10 }} />,
		);
		assert.match(html, /data-testid="break-divider"/);
		assert.ok(html.includes("On break"));
		assert.ok(!html.includes("<button"));
	});

	// plan 002 part 6: ended chip renders Break · {m:ss} and hides buttons
	it("renders Break · {m:ss} without buttons when ended", () => {
		const html = renderToStaticMarkup(
			<BreakDivider data={{ toolCallId: "c1", state: "ended", breakMs: 125_000 }} />,
		);
		assert.match(html, /data-testid="break-divider"/);
		assert.ok(html.includes("Break · 2:05"));
		assert.ok(!html.includes("<button"));

		const zeroHtml = renderToStaticMarkup(
			<BreakDivider data={{ toolCallId: "c1", state: "ended", breakMs: 0 }} />,
		);
		assert.ok(zeroHtml.includes("Break · 0:00"));
	});
});
