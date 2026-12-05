import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	SIDE_PANEL_DEFAULT_WIDTH,
	SIDE_PANEL_MIN_WIDTH,
	parseSidePanelWidth,
	sidePanelMaxWidth,
	sidePanelWidth,
} from "../components/side-panel-width.ts";

describe("side panel width model", () => {
	// plan 039 part 1: default 352 px and minimum 280 px
	it("exposes default 352 and minimum 280 constants", () => {
		assert.equal(SIDE_PANEL_DEFAULT_WIDTH, 352);
		assert.equal(SIDE_PANEL_MIN_WIDTH, 280);
	});

	// plan 039 part 1: sidePanelMaxWidth is Math.max(SIDE_PANEL_MIN_WIDTH, rowWidth - LESSON_MIN_WIDTH)
	it("computes max width as rowWidth minus LESSON_MIN_WIDTH (640)", () => {
		assert.equal(sidePanelMaxWidth(1600), 960);
		assert.equal(sidePanelMaxWidth(1200), 560);
		assert.equal(sidePanelMaxWidth(920), 280);
	});

	// plan 039 part 1: minimum 280 beats the lesson floor 640
	it("returns SIDE_PANEL_MIN_WIDTH when rowWidth minus 640 is below 280", () => {
		assert.equal(sidePanelMaxWidth(800), 280);
		assert.equal(sidePanelMaxWidth(640), 280);
		assert.equal(sidePanelMaxWidth(500), 280);
	});

	// plan 039 part 1: sidePanelMaxWidth returns Infinity when rowWidth <= 0
	it("returns Infinity when rowWidth is 0 or negative (not measured yet)", () => {
		assert.equal(sidePanelMaxWidth(0), Number.POSITIVE_INFINITY);
		assert.equal(sidePanelMaxWidth(-10), Number.POSITIVE_INFINITY);
	});

	// plan 039 part 1: sidePanelWidth(352, 1600) === 352
	it("keeps 352 at rowWidth 1600", () => {
		assert.equal(sidePanelWidth(352, 1600), 352);
	});

	// plan 039 part 1: sidePanelWidth(200, 1600) === 280
	it("clamps narrow wanted width to 280", () => {
		assert.equal(sidePanelWidth(200, 1600), 280);
	});

	// plan 039 part 1: sidePanelWidth(900, 1200) === 560
	it("clamps wide wanted width to rowWidth minus 640", () => {
		assert.equal(sidePanelWidth(900, 1200), 560);
	});

	// plan 039 part 1: sidePanelWidth(400, 800) === 280 (minimum beats the lesson floor)
	it("clamps to 280 when minimum beats lesson floor", () => {
		assert.equal(sidePanelWidth(400, 800), 280);
	});

	// plan 039 part 1: sidePanelWidth(500, 0) === 500 (row not measured)
	it("allows wanted width when row is not measured yet", () => {
		assert.equal(sidePanelWidth(500, 0), 500);
		assert.equal(sidePanelWidth(100, 0), 280);
	});

	// plan 039 part 1: sidePanelWidth(352.6, 1600) === 353
	it("rounds fractional wanted width", () => {
		assert.equal(sidePanelWidth(352.6, 1600), 353);
	});

	// plan 039 part 1: parseSidePanelWidth returns 352 for null, "", "abc", "200", "Infinity"
	it("returns 352 for null, empty, non-numeric, below-min, and non-finite inputs", () => {
		assert.equal(parseSidePanelWidth(null), 352);
		assert.equal(parseSidePanelWidth(""), 352);
		assert.equal(parseSidePanelWidth("abc"), 352);
		assert.equal(parseSidePanelWidth("200"), 352);
		assert.equal(parseSidePanelWidth("279"), 352);
		assert.equal(parseSidePanelWidth("Infinity"), 352);
	});

	// plan 039 part 1: parseSidePanelWidth returns 600 for "600" and "600.4"
	it("returns rounded integer when finite and at least 280", () => {
		assert.equal(parseSidePanelWidth("280"), 280);
		assert.equal(parseSidePanelWidth("600"), 600);
		assert.equal(parseSidePanelWidth("600.4"), 600);
	});
});
