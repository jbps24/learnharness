import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { it } from "node:test";
const { pickFormulaFile } = createRequire(import.meta.url)("../electron/formula-file-picker.cjs");

function fixture() {
	const win = {};
	const mainFrame = { url: "http://127.0.0.1:1234/" };
	const event = { sender: { mainFrame }, senderFrame: mainFrame };
	const saveCalls: unknown[][] = [];
	const openCalls: unknown[][] = [];
	const deps = {
		BrowserWindow: { fromWebContents: (sender: unknown) => sender === event.sender ? win : null },
		trustedAppWindows: new Set([win]),
		origin: "http://127.0.0.1:1234",
		dialog: {
			showSaveDialog: async (...args: unknown[]) => { saveCalls.push(args); return { canceled: false, filePath: "/course/Formulas.md" }; },
			showOpenDialog: async (...args: unknown[]) => { openCalls.push(args); return { canceled: false, filePaths: ["/course/Existing.md"] }; },
		},
	};
	return { win, mainFrame, event, deps, saveCalls, openCalls };
}

// plan 049 part 4: mode "new" calls showSaveDialog with Formulas.md and Markdown filter
it('mode "new" uses showSaveDialog with Formulas.md default and Markdown filter', async () => {
	const f = fixture();
	assert.equal(await pickFormulaFile(f.event, "new", f.deps), "/course/Formulas.md");
	assert.deepEqual(f.saveCalls, [[f.win, { defaultPath: "Formulas.md", filters: [{ name: "Markdown", extensions: ["md"] }] }]]);
	assert.deepEqual(f.openCalls, []);
});

// plan 049 part 4: .md added when the result does not end in it (any case)
it('mode "new" appends .md when missing and preserves .md in any case', async () => {
	const f = fixture();
	f.deps.dialog.showSaveDialog = async () => ({ canceled: false, filePath: "/course/Formulas" });
	assert.equal(await pickFormulaFile(f.event, "new", f.deps), "/course/Formulas.md");

	f.deps.dialog.showSaveDialog = async () => ({ canceled: false, filePath: "/course/Formulas.MD" });
	assert.equal(await pickFormulaFile(f.event, "new", f.deps), "/course/Formulas.MD");
});

// plan 049 part 4: mode "existing" calls showOpenDialog with openFile and Markdown filter
it('mode "existing" uses showOpenDialog with openFile and Markdown filter', async () => {
	const f = fixture();
	assert.equal(await pickFormulaFile(f.event, "existing", f.deps), "/course/Existing.md");
	assert.deepEqual(f.openCalls, [[f.win, { properties: ["openFile"], filters: [{ name: "Markdown", extensions: ["md"] }] }]]);
	assert.deepEqual(f.saveCalls, []);
});

// plan 049 part 4: cancelled -> null
for (const [canceled, filePath] of [[true, "/course/Ignored.md"], [false, undefined], [false, ""]] as const) {
	it(`mode "new" cancellation/empty result returns null (${canceled}, ${JSON.stringify(filePath)})`, async () => {
		const f = fixture();
		// @ts-expect-error Electron may return no filePath; the fixture type says string
		f.deps.dialog.showSaveDialog = async () => ({ canceled, filePath });
		assert.equal(await pickFormulaFile(f.event, "new", f.deps), null);
	});
}

// plan 049 part 4: cancelled -> null
for (const [canceled, filePaths] of [[true, ["/course/Ignored.md"]], [false, []]] as const) {
	it(`mode "existing" cancellation/empty result returns null (${canceled})`, async () => {
		const f = fixture();
		f.deps.dialog.showOpenDialog = async () => ({ canceled, filePaths: [...filePaths] });
		assert.equal(await pickFormulaFile(f.event, "existing", f.deps), null);
	});
}

// plan 049 part 4: other modes throw "Unsupported formula file picker mode."
for (const mode of [undefined, null, "folder", "save", { mode: "new" }]) {
	it(`rejects unsupported mode ${JSON.stringify(mode)} before opening a dialog`, async () => {
		const f = fixture();
		await assert.rejects(pickFormulaFile(f.event, mode, f.deps), /Unsupported formula file picker mode/);
		assert.deepEqual(f.saveCalls, []);
		assert.deepEqual(f.openCalls, []);
	});
}

// plan 049 part 4: same trust checks as electron/attachment-picker.cjs
for (const kind of ["unregistered window", "foreign origin", "subframe", "malformed origin", "unknown sender"] as const) {
	it(`rejects ${kind} before opening a dialog`, async () => {
		const f = fixture();
		if (kind === "unregistered window") f.deps.trustedAppWindows.clear();
		if (kind === "foreign origin") f.mainFrame.url = "http://127.0.0.1:5678/";
		if (kind === "malformed origin") f.mainFrame.url = "not-a-url";
		if (kind === "subframe") f.event.senderFrame = { ...f.mainFrame };
		if (kind === "unknown sender") f.deps.BrowserWindow.fromWebContents = () => null;
		await assert.rejects(pickFormulaFile(f.event, "new", f.deps), /Untrusted desktop request/);
		assert.deepEqual(f.saveCalls, []);
		assert.deepEqual(f.openCalls, []);
	});
}

// plan 049 part 4: dialog errors propagate without manufacturing a path
it("dialog errors propagate without manufacturing a path", async () => {
	const f = fixture();
	f.deps.dialog.showSaveDialog = async () => { throw new Error("fixture failure"); };
	await assert.rejects(pickFormulaFile(f.event, "new", f.deps), /fixture failure/);
});

// plan 049 part 4: electron/main.cjs registers lh:formula-file:pick
it("production IPC registration supplies the owned windows and exact application origin", () => {
	const main = readFileSync(new URL("../electron/main.cjs", import.meta.url), "utf8");
	assert.match(main, /ipcMain\.handle\("lh:formula-file:pick", \(event, mode\) => pickFormulaFile\(event, mode, \{\s*BrowserWindow, dialog, trustedAppWindows, origin: new URL\(url\)\.origin,/);
});
