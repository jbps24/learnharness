import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import { describe, it } from "node:test";
import { releaseNotesUrl } from "../components/settings/update-settings.tsx";

const require = createRequire(import.meta.url);
const { isForkVersion, zipEntry, canSwap } = require("../electron/fork-update.cjs");

describe("fork-update edge cases", () => {
	it("isForkVersion rejects an empty build number", () => {
		assert.equal(isForkVersion("1.2.3-fork."), false);
	});

	it("zipEntry ignores urls that only contain .zip", () => {
		const info = { files: [{ url: "a.zip.blockmap" }, { url: "b.dmg" }] };
		assert.equal(zipEntry(info), null);
		const zip = { url: "c.zip" };
		assert.equal(zipEntry({ files: [{ url: "a.zip.blockmap" }, zip] }), zip);
	});

	it("canSwap asks for write permission on the parent folder", () => {
		const calls: Array<[string, number]> = [];
		const ok = canSwap("/Applications/LearnHarness.app", (p: string, mode: number) => {
			calls.push([p, mode]);
		});
		assert.equal(ok, true);
		assert.deepEqual(calls, [["/Applications", fs.constants.W_OK]]);
		const readOnly = canSwap("/Applications/LearnHarness.app", (_p: string, mode: number) => {
			if (mode & fs.constants.W_OK) throw new Error("EACCES");
		});
		assert.equal(readOnly, false);
	});

	it("releaseNotesUrl keeps the homepage link for versions with trailing text", () => {
		const home = "https://github.com/amosblomqvist/learnharness";
		assert.equal(releaseNotesUrl("0.7.0-fork.3.1", home), `${home}/releases/tag/v0.7.0-fork.3.1`);
	});
});
