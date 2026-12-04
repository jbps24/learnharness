/* Mac fork updates without Squirrel: download, verify, stage, then swap the
 * bundle with a detached helper once the app has exited. All dependencies are
 * injected so this stays testable. */
const path = require("node:path");
const { createHash } = require("node:crypto");
const { zipEntry, downloadUrl, HELPER_SCRIPT } = require("./fork-update.cjs");

const BUNDLE_ID = "com.learnharness.LearnHarness";

function createMacSelfUpdate({ fetch, fs, execFile, spawn, cacheDir, bundlePath, pid, log = () => {} }) {
	let stagedVersion = null;
	let stagedApp = null;
	let spawned = false;

	function reset() {
		stagedVersion = null;
		stagedApp = null;
		try {
			fs.rmSync(cacheDir, { recursive: true, force: true });
		} catch (err) {
			log(`fork-update: could not clear cache (${err?.message ?? err})`);
		}
	}

	async function download(info) {
		if (stagedVersion && stagedVersion === info?.version) return;
		try {
			reset();
			const entry = zipEntry(info);
			if (!entry) throw new Error("no zip entry in update info");
			const res = await fetch(downloadUrl(info.version, entry.url));
			if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
			const data = Buffer.from(await res.arrayBuffer());
			fs.mkdirSync(cacheDir, { recursive: true });
			const zip = path.join(cacheDir, "update.zip");
			fs.writeFileSync(zip, data);
			if (createHash("sha512").update(data).digest("base64") !== entry.sha512) throw new Error("sha512 mismatch");
			const unpacked = path.join(cacheDir, "unpacked");
			await execFile("ditto", ["-x", "-k", zip, unpacked]);
			const app = path.join(unpacked, "LearnHarness.app");
			const { stdout } = await execFile("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleIdentifier", path.join(app, "Contents", "Info.plist")]);
			if (String(stdout).trim() !== BUNDLE_ID) throw new Error("unexpected bundle identifier");
			await execFile("codesign", ["--verify", "--deep", "--strict", app]);
			stagedVersion = info.version;
			stagedApp = app;
		} catch (err) {
			reset();
			throw err;
		}
	}

	function install({ relaunch }) {
		if (!stagedVersion || spawned) return false;
		spawn("/bin/sh", ["-c", HELPER_SCRIPT, "lh-update", String(pid), stagedApp, bundlePath, relaunch ? "relaunch" : "stay"], {
			detached: true,
			stdio: "ignore",
		}).unref();
		spawned = true;
		return true;
	}

	return { download, staged: () => stagedVersion, install };
}

module.exports = { createMacSelfUpdate };
