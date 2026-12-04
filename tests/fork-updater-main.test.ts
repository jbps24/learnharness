import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { createContext, runInContext } from "node:vm";

const mainFile = fileURLToPath(new URL("../electron/main.cjs", import.meta.url));
const mainSource = readFileSync(mainFile, "utf8");
const mainRequire = createRequire(mainFile);

function fixture({
	packaged = true,
	version = "0.7.0-fork.2",
	platform = "darwin",
	execPath = "/Applications/LearnHarness.app/Contents/MacOS/LearnHarness",
	downloadError = null as Error | null,
} = {}) {
	const order: string[] = [];
	const handles = new Map<string, (event: unknown) => unknown>();
	const listeners = new Map<string, (event: unknown) => void>();
	const windows: FakeWindow[] = [];
	const selfDownloads: unknown[] = [];
	const selfInstalls: { relaunch: boolean }[] = [];
	let stagedVersion: string | null = null;
	let updaterRequired = false;
	const userData = "/fixture/fork-user-data";

	class FakeUpdater extends EventEmitter {
		checks = 0;
		channel: string | undefined;
		allowDowngrade = true;
		allowPrerelease = false;
		autoDownload = false;
		autoInstallOnAppQuit = false;
		checkForUpdates() {
			this.checks++;
			this.emit("checking-for-update");
			return Promise.resolve({ updateInfo: { version } });
		}
		quitAndInstall() {
			order.push("quitAndInstall");
		}
	}
	const updater = new FakeUpdater();

	class FakeWebContents extends EventEmitter {
		mainFrame = { url: "http://127.0.0.1:9000/" };
		messages: { channel: string; value: unknown }[] = [];
		send(channel: string, value: unknown) {
			this.messages.push({ channel, value: JSON.parse(JSON.stringify(value)) });
		}
		isLoadingMainFrame() {
			return false;
		}
		setWindowOpenHandler() {}
		getZoomFactor() {
			return 1;
		}
	}

	class FakeWindow extends EventEmitter {
		webContents = new FakeWebContents();
		constructor() {
			super();
			windows.push(this);
		}
		loadURL() {}
		isMinimized() {
			return false;
		}
		restore() {}
		focus() {}
		show() {}
		static getAllWindows() {
			return windows;
		}
		static fromWebContents(contents: FakeWebContents) {
			return windows.find((win) => win.webContents === contents);
		}
	}

	const app = Object.assign(new EventEmitter(), {
		isPackaged: packaged,
		name: "LearnHarness",
		getVersion: () => version,
		setName() {},
		getPath: () => userData,
		setPath() {},
		requestSingleInstanceLock: () => false,
		quit() {
			order.push("quit");
		},
		whenReady: async () => {},
	});

	const electron = {
		app,
		BrowserWindow: FakeWindow,
		Menu: { buildFromTemplate: (v: unknown) => v, setApplicationMenu() {} },
		ipcMain: {
			on: (channel: string, fn: (event: unknown) => void) => listeners.set(channel, fn),
			handle: (channel: string, fn: (event: unknown) => unknown) => handles.set(channel, fn),
		},
		nativeTheme: { shouldUseDarkColors: true, themeSource: "system", on() {} },
		session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } },
		net: { fetch: async () => ({ ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0) }) },
	};

	const context = createContext({
		require: (id: string) => {
			if (id === "electron") return electron;
			if (id === "./dev-server-readiness.cjs") return { waitForDevServer: async () => {} };
			if (id === "electron-updater") {
				updaterRequired = true;
				return { autoUpdater: updater };
			}
			if (id === "./mac-self-update.cjs") {
				return {
					createMacSelfUpdate: () => ({
						download: async (info: { version?: string }) => {
							selfDownloads.push(info);
							if (downloadError) throw downloadError;
							stagedVersion = info?.version ?? null;
						},
						staged: () => stagedVersion,
						install: ({ relaunch }: { relaunch: boolean }) => {
							if (!stagedVersion) return false;
							selfInstalls.push({ relaunch });
							order.push(`install:${relaunch ? "relaunch" : "stay"}`);
							stagedVersion = null;
							return true;
						},
					}),
				};
			}
			if (id === "node:fs") {
				return {
					readFileSync: () => JSON.stringify({ version: 1, general: { autoUpdate: true } }),
					mkdirSync() {},
					appendFileSync() {},
					accessSync() {},
				};
			}
			return mainRequire(id);
		},
		process: {
			argv: [],
			env: { LH_DEV_URL: "http://127.0.0.1:9000" },
			platform,
			execPath,
			pid: 4242,
			on() {},
		},
		__dirname: path.dirname(mainFile),
		URL,
		AbortController,
		setInterval() {},
		setTimeout() {},
		fixtureChild: { kill: (signal: string) => order.push(signal) },
	});

	runInContext(mainSource, context, { filename: mainFile });
	order.length = 0;
	const run = (code: string) => runInContext(code, context);
	return {
		run,
		app,
		updater,
		windows,
		listeners,
		order,
		selfDownloads,
		selfInstalls,
		setStaged: (v: string | null) => {
			stagedVersion = v;
		},
		wasUpdaterRequired: () => updaterRequired,
		state: () => JSON.parse(JSON.stringify(run("updateState"))),
	};
}

describe("fork updater in electron/main.cjs", () => {
	// plan 041 part 3: version 0.7.0 -> status disabled with reason local-build, no updater required, no check after window open
	it("disables updater with reason local-build for non-fork version 0.7.0", async () => {
		const f = fixture({ version: "0.7.0" });
		await f.run("main()");
		assert.equal(f.wasUpdaterRequired(), false);
		assert.equal(f.updater.checks, 0);
		assert.equal(f.state().status, "disabled");
		assert.equal(f.state().reason, "local-build");
	});

	// plan 041 part 3: version 0.7.0-fork.2 on linux -> channel fork, allowDowngrade false, allowPrerelease true, autoDownload true
	it("configures electron-updater for fork channel on linux", () => {
		const f = fixture({ version: "0.7.0-fork.2", platform: "linux", execPath: "/opt/LearnHarness/learnharness" });
		f.run("setupAutoUpdater()");
		assert.equal(f.wasUpdaterRequired(), true);
		assert.equal(f.updater.channel, "fork");
		assert.equal(f.updater.allowDowngrade, false);
		assert.equal(f.updater.allowPrerelease, true);
		assert.equal(f.updater.autoDownload, true);
		assert.equal(f.updater.autoInstallOnAppQuit, true);
	});

	// plan 041 part 3: on darwin -> autoDownload false, update-available triggers self-updater download, statuses run downloading -> downloaded
	it("uses mac self-updater on darwin and transitions downloading -> downloaded", async () => {
		const f = fixture({ version: "0.7.0-fork.2", platform: "darwin" });
		f.run("setupAutoUpdater()");
		assert.equal(f.updater.autoDownload, false);
		assert.equal(f.updater.autoInstallOnAppQuit, false);

		const seen: string[] = [];
		f.updater.emit("update-available", { version: "0.7.0-fork.3", files: [] });
		seen.push(f.state().status);
		await new Promise((resolve) => setTimeout(resolve, 0));
		seen.push(f.state().status);

		assert.deepEqual(seen, ["downloading", "downloaded"]);
		assert.equal(f.state().version, "0.7.0-fork.3");
		assert.equal(f.state().reason, null);
		assert.equal(f.selfDownloads.length, 1);
	});

	// plan 041 part 3: a failing download(info) on darwin reports error (reason stays null)
	it("reports error when the mac self-updater download fails", async () => {
		const f = fixture({ version: "0.7.0-fork.2", platform: "darwin", downloadError: new Error("sha512 mismatch") });
		f.run("setupAutoUpdater()");
		f.updater.emit("update-available", { version: "0.7.0-fork.3", files: [] });
		assert.equal(f.state().status, "downloading");
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.equal(f.selfDownloads.length, 1);
		assert.equal(f.state().status, "error");
		assert.equal(f.state().reason, null);
	});

	// plan 041 part 3: a translocated bundle -> error and no download
	it("reports error and skips download for a translocated darwin bundle", async () => {
		const f = fixture({
			version: "0.7.0-fork.2",
			platform: "darwin",
			execPath: "/private/var/folders/xx/AppTranslocation/ABC/d/LearnHarness.app/Contents/MacOS/LearnHarness",
		});
		f.run("setupAutoUpdater()");
		f.updater.emit("update-available", { version: "0.7.0-fork.3", files: [] });
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.equal(f.state().status, "error");
		assert.equal(f.selfDownloads.length, 0);
	});

	// plan 041 part 3: lh:update-install handler kills the server, then spawns helper with relaunch, then quits
	it("lh:update-install on darwin kills server, spawns helper with relaunch, then quits", async () => {
		const f = fixture({ version: "0.7.0-fork.2", platform: "darwin" });
		await f.run("main()");
		f.setStaged("0.7.0-fork.3");
		f.run("serverProcess = fixtureChild");
		const win = f.windows[0]!;
		const install = f.listeners.get("lh:update-install")!;
		install({ sender: win.webContents, senderFrame: win.webContents.mainFrame });
		assert.deepEqual(f.order, ["SIGTERM", "install:relaunch", "quit"]);
	});

	// plan 041 part 3: will-quit with a staged update spawns it with stay
	it("will-quit with a staged update on darwin spawns helper with stay", async () => {
		const f = fixture({ version: "0.7.0-fork.2", platform: "darwin" });
		await f.run("main()");
		f.setStaged("0.7.0-fork.3");
		f.app.emit("will-quit");
		assert.deepEqual(f.selfInstalls, [{ relaunch: false }]);
	});
});
