/** Fork version calculation + CLI contract tests. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { nextForkVersion } from "../scripts/fork-version.mjs";

const cliPath = fileURLToPath(new URL("../scripts/fork-version.mjs", import.meta.url));

describe("nextForkVersion", () => {
	// plan 041 part 2: nextForkVersion("0.7.0", []) -> 0.7.0-fork.1
	it("returns <base>-fork.1 when tags array is empty", () => {
		assert.equal(nextForkVersion("0.7.0", []), "0.7.0-fork.1");
	});

	// plan 041 part 2: ["v0.7.0-fork.1","v0.7.0-fork.2"] -> 0.7.0-fork.3
	it("increments the highest matching fork number", () => {
		assert.equal(nextForkVersion("0.7.0", ["v0.7.0-fork.1", "v0.7.0-fork.2"]), "0.7.0-fork.3");
	});

	// plan 041 part 2: N compares as an integer, so fork.10 beats fork.9
	it("compares fork numbers as integers so fork.10 beats fork.9", () => {
		assert.equal(nextForkVersion("0.7.0", ["v0.7.0-fork.9", "v0.7.0-fork.10"]), "0.7.0-fork.11");
	});

	// plan 041 part 2: ("0.8.0", ["v0.7.0-fork.5"]) -> 0.8.0-fork.1
	it("restarts at fork.1 when the base version changes", () => {
		assert.equal(nextForkVersion("0.8.0", ["v0.7.0-fork.5"]), "0.8.0-fork.1");
	});

	// plan 041 part 2: upstream, untagged-v, non-numeric and other-base tags are ignored; the dot is escaped
	it("ignores upstream, unprefixed, non-numeric, and other-base tags with escaped dots", () => {
		assert.equal(
			nextForkVersion("0.7.0", [
				"v0.7.0",
				"v0.6.1",
				"0.7.0-fork.4",
				"v0.7.0-fork.x",
				"v0.7.01-fork.3",
				"v10.7.0-fork.8",
				"v0a7a0-fork.2",
			]),
			"0.7.0-fork.1",
		);
	});

	// plan 041 part 2: base must match ^\d+\.\d+\.\d+$, else throw Error("fork-version: base version must be plain x.y.z, got <base>")
	it("throws when base is not a plain x.y.z version", () => {
		assert.throws(
			() => nextForkVersion("0.7.0-fork.1", []),
			{ message: "fork-version: base version must be plain x.y.z, got 0.7.0-fork.1" },
		);
		assert.throws(
			() => nextForkVersion("0.7", []),
			{ message: "fork-version: base version must be plain x.y.z, got 0.7" },
		);
	});
});

describe("fork-version CLI", () => {
	// plan 041 part 2: CLI against temp dir with package.json {"version":"0.7.0"} and slurped pages prints 0.7.0-fork.3\n, exit 0
	it("reads package.json and slurped gh api pages and prints the next fork version", () => {
		const dir = mkdtempSync(join(tmpdir(), "lh-fork-version-"));
		try {
			writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "0.7.0" }));
			const releasesPath = join(dir, "releases.json");
			writeFileSync(
				releasesPath,
				JSON.stringify([[{ tag_name: "v0.7.0-fork.1" }], [{ tag_name: "v0.7.0-fork.2" }]]),
			);
			const result = spawnSync(process.execPath, [cliPath, releasesPath], { cwd: dir, encoding: "utf8" });
			assert.equal(result.status, 0);
			assert.equal(result.stdout, "0.7.0-fork.3\n");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	// plan 041 part 2: on a bad base it exits 1 with the message on stderr
	it("exits 1 with an error on stderr when package.json base is not plain x.y.z", () => {
		const dir = mkdtempSync(join(tmpdir(), "lh-fork-version-bad-"));
		try {
			writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "0.7.0-fork.1" }));
			const releasesPath = join(dir, "releases.json");
			writeFileSync(releasesPath, JSON.stringify([[]]));
			const result = spawnSync(process.execPath, [cliPath, releasesPath], { cwd: dir, encoding: "utf8" });
			assert.equal(result.status, 1);
			assert.match(result.stderr, /fork-version: base version must be plain x\.y\.z, got 0\.7\.0-fork\.1/);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
