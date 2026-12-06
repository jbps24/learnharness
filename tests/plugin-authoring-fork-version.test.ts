import assert from "node:assert/strict";
import { test } from "node:test";
import { authoringAppVersion } from "../scripts/build-plugin-authoring.mjs";

// plan 044 part 1: authoringAppVersion returns the x.y.z part of a plain or -fork.<digits> version
test("authoringAppVersion returns base x.y.z for plain and -fork.N versions", () => {
	assert.equal(authoringAppVersion("0.8.0"), "0.8.0");
	assert.equal(authoringAppVersion("0.8.0-fork.2"), "0.8.0");
});

// plan 044 part 1: authoringAppVersion throws Error("Authoring requires a numeric app version") otherwise
test("authoringAppVersion rejects non-fork prereleases and malformed versions", () => {
	for (const invalid of ["0.8.0-beta.1", "0.8", "0.8.0-fork"]) {
		assert.throws(
			() => authoringAppVersion(invalid),
			{ message: "Authoring requires a numeric app version" },
		);
	}
});
