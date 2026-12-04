import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";

const require = createRequire(import.meta.url);
const { HELPER_SCRIPT } = require("../electron/fork-update.cjs");
const { createMacSelfUpdate } = require("../electron/mac-self-update.cjs");

const tempDirs: string[] = [];

function makeCacheDir() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-mac-self-update-"));
	tempDirs.push(dir);
	return path.join(dir, "fork-update");
}

function sha512Base64(data: Buffer) {
	return createHash("sha512").update(data).digest("base64");
}

function makeDeps({
	zipBytes = Buffer.from("fake-zip-payload"),
	status = 200,
	bundleId = "com.learnharness.LearnHarness",
	codesignError = null as Error | null,
} = {}) {
	const cacheDir = makeCacheDir();
	const bundlePath = "/Applications/LearnHarness.app";
	const fetches: string[] = [];
	const execCalls: { cmd: string; args: string[] }[] = [];
	const spawns: { cmd: string; args: string[]; opts: unknown; unrefCount: number }[] = [];
	const logs: string[] = [];

	const fakeFs = {
		rmSync: fs.rmSync,
		mkdirSync: fs.mkdirSync,
		writeFileSync: fs.writeFileSync,
		readFileSync: fs.readFileSync,
		existsSync: fs.existsSync,
		readdirSync: fs.readdirSync,
	};

	const control = { status };
	const fetch = async (url: string) => {
		fetches.push(url);
		const status = control.status;
		return {
			ok: status >= 200 && status < 300,
			status,
			arrayBuffer: async () => zipBytes.buffer.slice(zipBytes.byteOffset, zipBytes.byteOffset + zipBytes.byteLength),
		};
	};

	const execFile = async (cmd: string, args: string[]) => {
		execCalls.push({ cmd, args });
		if (cmd === "ditto") {
			const dest = args[args.length - 1]!;
			fs.mkdirSync(path.join(dest, "LearnHarness.app", "Contents"), { recursive: true });
			return { stdout: "", stderr: "" };
		}
		if (cmd === "/usr/libexec/PlistBuddy") {
			return { stdout: `${bundleId}\n`, stderr: "" };
		}
		if (cmd === "codesign") {
			if (codesignError) throw codesignError;
			return { stdout: "", stderr: "" };
		}
		throw new Error(`unexpected execFile: ${cmd}`);
	};

	const spawn = (cmd: string, args: string[], opts: unknown) => {
		const record = { cmd, args, opts, unrefCount: 0 };
		spawns.push(record);
		return {
			unref() {
				record.unrefCount++;
			},
		};
	};

	const updater = createMacSelfUpdate({
		fetch,
		fs: fakeFs,
		execFile,
		spawn,
		cacheDir,
		bundlePath,
		pid: 9876,
		log: (msg: string) => logs.push(msg),
	});

	return { updater, cacheDir, bundlePath, fetches, execCalls, spawns, logs, zipBytes, control };
}

afterEach(() => {
	for (const dir of tempDirs.splice(0)) {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

describe("createMacSelfUpdate", () => {
	// plan 041 part 3: happy path stages and reports the version, and install({relaunch:true}) spawns /bin/sh detached once
	it("stages the downloaded app and spawns the helper once on install", async () => {
		const d = makeDeps();
		const info = {
			version: "0.7.0-fork.2",
			files: [
				{ url: "LearnHarness-0.7.0-fork.2-arm64.dmg", sha512: "ignored" },
				{ url: "LearnHarness-0.7.0-fork.2-arm64-mac.zip", sha512: sha512Base64(d.zipBytes) },
			],
		};

		await d.updater.download(info);
		assert.equal(d.updater.staged(), "0.7.0-fork.2");
		assert.equal(d.fetches.length, 1);

		assert.equal(d.updater.install({ relaunch: true }), true);
		assert.equal(d.spawns.length, 1);
		assert.equal(d.spawns[0]!.cmd, "/bin/sh");
		assert.deepEqual(d.spawns[0]!.args, [
			"-c",
			HELPER_SCRIPT,
			"lh-update",
			"9876",
			path.join(d.cacheDir, "unpacked", "LearnHarness.app"),
			d.bundlePath,
			"relaunch",
		]);
		assert.deepEqual(d.spawns[0]!.opts, { detached: true, stdio: "ignore" });
		assert.equal(d.spawns[0]!.unrefCount, 1);

		assert.equal(d.updater.install({ relaunch: true }), false);
		assert.equal(d.spawns.length, 1);
	});

	// plan 041 part 3: sha512 mismatch, non-2xx, wrong identifier, codesign failure and missing zip entry each reject, leave nothing staged and clear the cache
	it("rejects, clears cache, and leaves nothing staged on sha512 mismatch", async () => {
		const d = makeDeps();
		await assert.rejects(
			() =>
				d.updater.download({
					version: "0.7.0-fork.2",
					files: [{ url: "LearnHarness-0.7.0-fork.2-arm64-mac.zip", sha512: "wrong-hash" }],
				}),
			/sha512 mismatch/,
		);
		assert.equal(d.updater.staged(), null);
		assert.equal(fs.existsSync(d.cacheDir), false);
	});

	// plan 041 part 3: non-2xx fetch rejects, clears cache, leaves nothing staged
	it("rejects, clears cache, and leaves nothing staged on non-2xx response", async () => {
		const d = makeDeps({ status: 404 });
		await assert.rejects(() =>
			d.updater.download({
				version: "0.7.0-fork.2",
				files: [{ url: "LearnHarness-0.7.0-fork.2-arm64-mac.zip", sha512: sha512Base64(d.zipBytes) }],
			}),
		);
		assert.equal(d.updater.staged(), null);
		assert.equal(fs.existsSync(d.cacheDir), false);
	});

	// plan 041 part 3: wrong CFBundleIdentifier rejects, clears cache, leaves nothing staged
	it("rejects, clears cache, and leaves nothing staged on wrong bundle identifier", async () => {
		const d = makeDeps({ bundleId: "com.example.WrongApp" });
		await assert.rejects(() =>
			d.updater.download({
				version: "0.7.0-fork.2",
				files: [{ url: "LearnHarness-0.7.0-fork.2-arm64-mac.zip", sha512: sha512Base64(d.zipBytes) }],
			}),
		);
		assert.equal(d.updater.staged(), null);
		assert.equal(fs.existsSync(d.cacheDir), false);
	});

	// plan 041 part 3: codesign failure rejects, clears cache, leaves nothing staged
	it("rejects, clears cache, and leaves nothing staged on codesign failure", async () => {
		const d = makeDeps({ codesignError: new Error("invalid signature") });
		await assert.rejects(() =>
			d.updater.download({
				version: "0.7.0-fork.2",
				files: [{ url: "LearnHarness-0.7.0-fork.2-arm64-mac.zip", sha512: sha512Base64(d.zipBytes) }],
			}),
		);
		assert.equal(d.updater.staged(), null);
		assert.equal(fs.existsSync(d.cacheDir), false);
	});

	// plan 041 part 3: missing zip entry rejects, clears cache, leaves nothing staged
	it("rejects, clears cache, and leaves nothing staged when zip entry is missing", async () => {
		const d = makeDeps();
		await assert.rejects(() =>
			d.updater.download({
				version: "0.7.0-fork.2",
				files: [{ url: "LearnHarness-0.7.0-fork.2-arm64.dmg", sha512: "abc" }],
			}),
		);
		assert.equal(d.updater.staged(), null);
		assert.equal(fs.existsSync(d.cacheDir), false);
	});

	// plan 041 part 3: a second download of the staged version does not fetch
	it("does not fetch again when the same version is already staged", async () => {
		const d = makeDeps();
		const info = {
			version: "0.7.0-fork.2",
			files: [{ url: "LearnHarness-0.7.0-fork.2-arm64-mac.zip", sha512: sha512Base64(d.zipBytes) }],
		};
		await d.updater.download(info);
		await d.updater.download(info);
		assert.equal(d.fetches.length, 1);
		assert.equal(d.updater.staged(), "0.7.0-fork.2");
	});

	// plan 041 part 3: install({ relaunch: false }) passes "stay" as the last helper argument
	it("spawns the helper with stay when relaunch is false", async () => {
		const d = makeDeps();
		await d.updater.download({
			version: "0.7.0-fork.2",
			files: [{ url: "LearnHarness-0.7.0-fork.2-arm64-mac.zip", sha512: sha512Base64(d.zipBytes) }],
		});
		assert.equal(d.updater.install({ relaunch: false }), true);
		assert.equal(d.spawns.length, 1);
		assert.equal(d.spawns[0]!.args[d.spawns[0]!.args.length - 1], "stay");
		assert.equal(d.spawns[0]!.args[4], path.join(d.cacheDir, "unpacked", "LearnHarness.app"));
	});

	// plan 041 part 3: any throw clears cacheDir and the staged state, also when a version was already staged
	it("a failing download of a newer version clears an earlier staged update", async () => {
		const d = makeDeps();
		await d.updater.download({
			version: "0.7.0-fork.2",
			files: [{ url: "LearnHarness-0.7.0-fork.2-arm64-mac.zip", sha512: sha512Base64(d.zipBytes) }],
		});
		assert.equal(d.updater.staged(), "0.7.0-fork.2");
		d.control.status = 500;
		await assert.rejects(() =>
			d.updater.download({
				version: "0.7.0-fork.3",
				files: [{ url: "LearnHarness-0.7.0-fork.3-arm64-mac.zip", sha512: sha512Base64(d.zipBytes) }],
			}),
		);
		assert.equal(d.updater.staged(), null);
		assert.equal(fs.existsSync(d.cacheDir), false);
		assert.equal(d.updater.install({ relaunch: true }), false);
		assert.equal(d.spawns.length, 0);
	});

	// plan 041 part 3: install with nothing staged returns false and spawns nothing
	it("install returns false and spawns nothing when nothing is staged", () => {
		const d = makeDeps();
		assert.equal(d.updater.staged(), null);
		assert.equal(d.updater.install({ relaunch: true }), false);
		assert.equal(d.spawns.length, 0);
	});
});
