import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePluginManifest, pluginAppVersion } from "../src/core/plugins.ts";

function manifest(minAppVersion: string, overrides: Record<string, unknown> = {}) {
	return {
		id: "fork-check",
		apiVersion: 1,
		name: "Fork check",
		version: "1.0.0",
		minAppVersion,
		main: "index.js",
		...overrides,
	};
}

// plan 044 part 1: pluginAppVersion returns the x.y.z part of a plain or -fork.N app version
test("pluginAppVersion returns base x.y.z for plain and -fork.N app versions", () => {
	assert.equal(pluginAppVersion("0.8.0"), "0.8.0");
	assert.equal(pluginAppVersion("0.8.0-fork.3"), "0.8.0");
	assert.equal(pluginAppVersion("10.2.13-fork.12"), "10.2.13");
});

// plan 044 part 1: pluginAppVersion throws Error("Versions must have three numeric components (x.y.z)") for anything else
test("pluginAppVersion rejects non-fork prereleases and malformed versions", () => {
	for (const invalid of ["0.8.0-beta.1", "0.8.0.3", "0.8.0-fork", "0.8.0-fork.x", "01.8.0-fork.1", ""]) {
		assert.throws(
			() => pluginAppVersion(invalid),
			{ message: "Versions must have three numeric components (x.y.z)" },
		);
	}
});

// plan 044 part 1: parsePluginManifest(manifest("0.8.0"), "fork-check", "0.8.0-fork.3") succeeds, and so does minAppVersion "0.7.9"
test("parsePluginManifest accepts fork app version when minAppVersion is met", () => {
	const exact = parsePluginManifest(manifest("0.8.0"), "fork-check", "0.8.0-fork.3");
	assert.equal(exact.id, "fork-check");
	assert.equal(exact.minAppVersion, "0.8.0");

	const older = parsePluginManifest(manifest("0.7.9"), "fork-check", "0.8.0-fork.3");
	assert.equal(older.id, "fork-check");
	assert.equal(older.minAppVersion, "0.7.9");
});

// plan 044 part 1: minAppVersion "0.8.1" with app "0.8.0-fork.3" throws Requires LearnHarness 0.8.1 or newer
test("parsePluginManifest rejects fork app version below minAppVersion", () => {
	assert.throws(
		() => parsePluginManifest(manifest("0.8.1"), "fork-check", "0.8.0-fork.3"),
		{ message: "Requires LearnHarness 0.8.1 or newer" },
	);
});

// plan 044 part 1: app "0.8.0-beta.1" throws Versions must have three numeric components (x.y.z)
test("parsePluginManifest rejects non-fork prerelease app version", () => {
	assert.throws(
		() => parsePluginManifest(manifest("0.8.0"), "fork-check", "0.8.0-beta.1"),
		{ message: "Versions must have three numeric components (x.y.z)" },
	);
});

// plan 044 part 1: manifest version "1.0.0-fork.1" and minAppVersion "0.8.0-fork.1" each still throw Versions must have three numeric components (x.y.z) with app "0.8.0-fork.3"
test("parsePluginManifest still rejects -fork.N in manifest version and minAppVersion", () => {
	assert.throws(
		() => parsePluginManifest(manifest("0.8.0", { version: "1.0.0-fork.1" }), "fork-check", "0.8.0-fork.3"),
		{ message: "Versions must have three numeric components (x.y.z)" },
	);
	assert.throws(
		() => parsePluginManifest(manifest("0.8.0-fork.1"), "fork-check", "0.8.0-fork.3"),
		{ message: "Versions must have three numeric components (x.y.z)" },
	);
});
