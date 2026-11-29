import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { openBreakOffer } from "../src/core/index.ts";

describe("openBreakOffer", () => {
	const offer = { toolCallId: "brk_1", state: "offered" as const, lengthMinutes: 10 };

	// plan 023 part 1: openBreakOffer returns newest when state is offered, not away, and not busy
	it("returns the offer when offered, not away, and not busy", () => {
		assert.equal(openBreakOffer(offer, false, false), offer);
	});

	// plan 023 part 1: openBreakOffer returns undefined when busy
	it("returns undefined when busy", () => {
		assert.equal(openBreakOffer(offer, false, true), undefined);
	});

	// plan 023 part 1: openBreakOffer returns undefined when away
	it("returns undefined when away", () => {
		assert.equal(openBreakOffer(offer, true, false), undefined);
		assert.equal(openBreakOffer(offer, true, true), undefined);
	});

	// plan 023 part 1: openBreakOffer returns undefined for taken, skipped, and ended
	it("returns undefined for taken, skipped, and ended states", () => {
		assert.equal(openBreakOffer({ state: "taken" }, false, false), undefined);
		assert.equal(openBreakOffer({ state: "skipped" }, false, false), undefined);
		assert.equal(openBreakOffer({ state: "ended" }, false, false), undefined);
	});

	// plan 023 part 1: openBreakOffer returns undefined for undefined
	it("returns undefined when newest is undefined", () => {
		assert.equal(openBreakOffer(undefined, false, false), undefined);
	});
});
