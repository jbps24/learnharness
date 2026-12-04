import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";

const require = createRequire(import.meta.url);
const {
	FORK_REPO,
	isForkVersion,
	zipEntry,
	downloadUrl,
	bundleFromExec,
	canSwap,
	HELPER_SCRIPT,
} = require("../electron/fork-update.cjs");

const tempDirs: string[] = [];

function makeTempDir() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-fork-update-"));
	tempDirs.push(dir);
	return dir;
}

function exitedPid() {
	const res = spawnSync("/bin/sh", ["-c", "exit 0"]);
	assert.ok(typeof res.pid === "number" && res.pid > 0);
	return String(res.pid);
}

function setupFakeTools(
	binDir: string,
	{ dittoFail = false, dittoPartial = false } = {},
) {
	const logFile = path.join(binDir, "calls.log");
	const writeTool = (name: string, body: string) => {
		const p = path.join(binDir, name);
		fs.writeFileSync(p, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
	};
	writeTool(
		"ditto",
		[
			`printf 'ditto %s|%s\\n' "$1" "$2" >> "${logFile}"`,
			dittoPartial
				? 'mkdir -p "$2" && echo partial > "$2/partial.txt"\nexit 1'
				: dittoFail
					? "exit 1"
					: 'mkdir -p "$2" && cp -R "$1"/. "$2"/',
		].join("\n"),
	);
	writeTool(
		"xattr",
		`printf 'xattr %s|%s|%s\\n' "$1" "$2" "$3" >> "${logFile}"\nexit 1`,
	);
	writeTool(
		"open",
		`printf 'open %s\\n' "$1" >> "${logFile}"`,
	);
	return logFile;
}

afterEach(() => {
	for (const dir of tempDirs.splice(0)) {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

describe("fork-update helpers", () => {
	// plan 041 part 3: FORK_REPO = "jbps24/learnharness"
	it("exposes FORK_REPO", () => {
		assert.equal(FORK_REPO, "jbps24/learnharness");
	});

	// plan 041 part 3: isForkVersion true for 0.7.0-fork.3; false for 0.7.0, 0.7.0-fork, 0.7.0-beta.1, 0.7.0-fork.3.1
	it("isForkVersion matches only <x>.<y>.<z>-fork.<N>", () => {
		assert.equal(isForkVersion("0.7.0-fork.3"), true);
		for (const v of ["0.7.0", "0.7.0-fork", "0.7.0-beta.1", "0.7.0-fork.3.1"]) {
			assert.equal(isForkVersion(v), false, v);
		}
	});

	// plan 041 part 3: zipEntry picks the zip over the dmg, or null
	it("zipEntry picks the first .zip file or returns null", () => {
		const dmg = { url: "LearnHarness-0.7.0-fork.2-arm64.dmg", sha512: "a" };
		const zip = { url: "LearnHarness-0.7.0-fork.2-arm64-mac.zip", sha512: "b" };
		assert.deepEqual(zipEntry({ files: [dmg, zip] }), zip);
		assert.equal(zipEntry({ files: [dmg] }), null);
		assert.equal(zipEntry({ files: [] }), null);
		assert.equal(zipEntry({}), null);
	});

	// plan 041 part 3: downloadUrl("0.7.0-fork.2", "LearnHarness-0.7.0-fork.2-arm64-mac.zip") is exact
	it("downloadUrl constructs the GitHub release asset URL", () => {
		assert.equal(
			downloadUrl("0.7.0-fork.2", "LearnHarness-0.7.0-fork.2-arm64-mac.zip"),
			"https://github.com/jbps24/learnharness/releases/download/v0.7.0-fork.2/LearnHarness-0.7.0-fork.2-arm64-mac.zip",
		);
	});

	// plan 041 part 3: downloadUrl encodes the file name with encodeURIComponent
	it("downloadUrl percent-encodes the file name", () => {
		assert.equal(
			downloadUrl("0.7.0-fork.2", "Learn Harness+1 arm64.zip"),
			`https://github.com/jbps24/learnharness/releases/download/v0.7.0-fork.2/${encodeURIComponent("Learn Harness+1 arm64.zip")}`,
		);
	});

	// plan 041 part 3: bundleFromExec("/Applications/LearnHarness.app/Contents/MacOS/LearnHarness") -> /Applications/LearnHarness.app
	it("bundleFromExec resolves the .app directory three levels up", () => {
		assert.equal(
			bundleFromExec("/Applications/LearnHarness.app/Contents/MacOS/LearnHarness"),
			"/Applications/LearnHarness.app",
		);
	});

	// plan 041 part 3: canSwap is false for a translocated path and for a throwing accessSync
	it("canSwap rejects AppTranslocation and non-writable parent dirs", () => {
		assert.equal(
			canSwap("/private/var/folders/xx/AppTranslocation/ABC/d/LearnHarness.app", () => {}),
			false,
		);
		assert.equal(
			canSwap("/Applications/LearnHarness.app", () => {
				throw new Error("EACCES");
			}),
			false,
		);
		const checked: string[] = [];
		assert.equal(
			canSwap("/Applications/LearnHarness.app", (dir: string) => {
				checked.push(dir);
			}),
			true,
		);
		assert.deepEqual(checked, ["/Applications"]);
	});
});

describe("HELPER_SCRIPT", () => {
	// plan 041 part 3: target is replaced by staged dir, backup is removed, and open is called only for relaunch
	it("replaces target, removes backup and staged, ignores xattr failure, and opens only for relaunch", () => {
		for (const mode of ["relaunch", "stay"] as const) {
			const root = makeTempDir();
			const binDir = path.join(root, "bin");
			fs.mkdirSync(binDir);
			const logFile = setupFakeTools(binDir);
			const staged = path.join(root, "staged.app");
			const target = path.join(root, "target.app");
			fs.mkdirSync(staged);
			fs.writeFileSync(path.join(staged, "marker.txt"), "new-version");
			fs.mkdirSync(target);
			fs.writeFileSync(path.join(target, "marker.txt"), "old-version");

			const res = spawnSync(
				"/bin/sh",
				["-c", HELPER_SCRIPT, "lh-update", exitedPid(), staged, target, mode],
				{ env: { ...process.env, PATH: `${binDir}:${process.env.PATH}` }, encoding: "utf8" },
			);
			assert.equal(res.status, 0, res.stderr);
			assert.equal(fs.readFileSync(path.join(target, "marker.txt"), "utf8"), "new-version");
			assert.equal(fs.existsSync(`${target}.lh-old`), false);
			assert.equal(fs.existsSync(staged), false);
			const calls = fs.readFileSync(logFile, "utf8").trim().split("\n");
			assert.equal(calls.some((line) => line === `open ${target}`), mode === "relaunch");
		}
	});

	// plan 041 part 3: with a failing fake ditto, the original target is restored byte-for-byte and the exit is non-zero
	it("restores original target byte-for-byte and exits non-zero when ditto fails", () => {
		const root = makeTempDir();
		const binDir = path.join(root, "bin");
		fs.mkdirSync(binDir);
		setupFakeTools(binDir, { dittoFail: true });
		const staged = path.join(root, "staged.app");
		const target = path.join(root, "target.app");
		fs.mkdirSync(staged);
		fs.writeFileSync(path.join(staged, "payload.bin"), Buffer.from([1, 2, 3]));
		fs.mkdirSync(target);
		const originalBytes = Buffer.from([0xde, 0xad, 0xbe, 0xef, 0x00, 0x42]);
		fs.writeFileSync(path.join(target, "payload.bin"), originalBytes);

		const res = spawnSync(
			"/bin/sh",
			["-c", HELPER_SCRIPT, "lh-update", exitedPid(), staged, target, "relaunch"],
			{ env: { ...process.env, PATH: `${binDir}:${process.env.PATH}` }, encoding: "utf8" },
		);
		assert.notEqual(res.status, 0);
		assert.deepEqual(fs.readFileSync(path.join(target, "payload.bin")), originalBytes);
		assert.equal(fs.existsSync(`${target}.lh-old`), false);
	});

	// plan 041 part 3: a failing ditto first removes the partial target (rm -rf "$3"), then restores "$3.lh-old"
	it("removes a partially written target before restoring the backup", () => {
		const root = makeTempDir();
		const binDir = path.join(root, "bin");
		fs.mkdirSync(binDir);
		setupFakeTools(binDir, { dittoPartial: true });
		const staged = path.join(root, "staged.app");
		const target = path.join(root, "target.app");
		fs.mkdirSync(staged);
		fs.mkdirSync(target);
		fs.writeFileSync(path.join(target, "old.txt"), "old");

		const res = spawnSync(
			"/bin/sh",
			["-c", HELPER_SCRIPT, "lh-update", exitedPid(), staged, target, "stay"],
			{ env: { ...process.env, PATH: `${binDir}:${process.env.PATH}` }, encoding: "utf8" },
		);
		assert.equal(res.status, 1);
		assert.equal(fs.readFileSync(path.join(target, "old.txt"), "utf8"), "old");
		assert.equal(fs.existsSync(path.join(target, "partial.txt")), false);
		assert.equal(fs.existsSync(`${target}.lh-old`), false);
	});

	// plan 041 part 3: if moving "$3" to "$3.lh-old" fails, exit 1 and do not run ditto
	it("exits 1 without running ditto when the target cannot be moved aside", () => {
		const root = makeTempDir();
		const binDir = path.join(root, "bin");
		fs.mkdirSync(binDir);
		const logFile = setupFakeTools(binDir);
		const staged = path.join(root, "staged.app");
		const target = path.join(root, "missing.app");
		fs.mkdirSync(staged);
		fs.writeFileSync(path.join(staged, "marker.txt"), "new");

		const res = spawnSync(
			"/bin/sh",
			["-c", HELPER_SCRIPT, "lh-update", exitedPid(), staged, target, "relaunch"],
			{ env: { ...process.env, PATH: `${binDir}:${process.env.PATH}` }, encoding: "utf8" },
		);
		assert.equal(res.status, 1);
		assert.equal(fs.existsSync(target), false);
		assert.equal(fs.existsSync(`${target}.lh-old`), false);
		assert.equal(fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8").includes("ditto") : false, false);
	});

	// plan 041 part 3: it waits while kill -0 "$1" succeeds, touching nothing until the process exits
	it("waits for a running pid to exit before replacing the target", async () => {
		const root = makeTempDir();
		const binDir = path.join(root, "bin");
		fs.mkdirSync(binDir);
		setupFakeTools(binDir);
		const staged = path.join(root, "staged.app");
		const target = path.join(root, "target.app");
		fs.mkdirSync(staged);
		fs.writeFileSync(path.join(staged, "marker.txt"), "new");
		fs.mkdirSync(target);
		fs.writeFileSync(path.join(target, "marker.txt"), "old");

		const sleeper = spawn("/bin/sleep", ["2"], { stdio: "ignore" });
		const started = Date.now();
		const res = await new Promise<{ status: number | null; stderr: string }>((resolve, reject) => {
			const child = spawn(
				"/bin/sh",
				["-c", HELPER_SCRIPT, "lh-update", String(sleeper.pid), staged, target, "stay"],
				{ env: { ...process.env, PATH: `${binDir}:${process.env.PATH}` }, stdio: ["ignore", "ignore", "pipe"] },
			);
			let stderr = "";
			child.stderr?.setEncoding("utf8");
			child.stderr?.on("data", (chunk: string) => {
				stderr += chunk;
			});
			child.on("error", reject);
			child.on("close", (status) => {
				resolve({ status, stderr });
			});
		});
		const elapsed = Date.now() - started;
		sleeper.kill();
		assert.equal(res.status, 0, res.stderr);
		assert.ok(elapsed >= 1000, `helper returned after ${elapsed} ms`);
		assert.equal(fs.readFileSync(path.join(target, "marker.txt"), "utf8"), "new");
	});

	// plan 041 part 3: paths containing spaces and $ work
	it("handles paths containing spaces and $ characters", () => {
		const root = makeTempDir();
		const binDir = path.join(root, "bin");
		fs.mkdirSync(binDir);
		const logFile = setupFakeTools(binDir);
		const staged = path.join(root, "staged $app dir", "LearnHarness $1.app");
		const target = path.join(root, "target $app dir", "LearnHarness $1.app");
		fs.mkdirSync(staged, { recursive: true });
		fs.writeFileSync(path.join(staged, "version.txt"), "updated");
		fs.mkdirSync(target, { recursive: true });
		fs.writeFileSync(path.join(target, "version.txt"), "old");

		const res = spawnSync(
			"/bin/sh",
			["-c", HELPER_SCRIPT, "lh-update", exitedPid(), staged, target, "relaunch"],
			{ env: { ...process.env, PATH: `${binDir}:${process.env.PATH}` }, encoding: "utf8" },
		);
		assert.equal(res.status, 0, res.stderr);
		assert.equal(fs.readFileSync(path.join(target, "version.txt"), "utf8"), "updated");
		const calls = fs.readFileSync(logFile, "utf8");
		assert.ok(calls.includes(`open ${target}`));
	});
});
