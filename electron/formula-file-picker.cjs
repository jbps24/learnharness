"use strict";
const { trustedSender } = require("./chatgpt-ipc.cjs");

const FILTERS = [{ name: "Markdown", extensions: ["md"] }];

/** Path reference only: a fixed save or open dialog for the formula sheet's Markdown file.
 * Keep the mode whitelist and all trust checks in the main process. */
async function pickFormulaFile(event, mode, { BrowserWindow, dialog, trustedAppWindows, origin }) {
	const win = BrowserWindow.fromWebContents(event.sender);
	if (!trustedAppWindows.has(win) || !trustedSender(event, origin, BrowserWindow)) throw new Error("Untrusted desktop request.");
	if (mode === "new") {
		const result = await dialog.showSaveDialog(win, { defaultPath: "Exam notes.md", filters: FILTERS });
		if (result.canceled || !result.filePath) return null;
		return /\.md$/i.test(result.filePath) ? result.filePath : `${result.filePath}.md`;
	}
	if (mode === "existing") {
		const result = await dialog.showOpenDialog(win, { properties: ["openFile"], filters: FILTERS });
		return result.canceled ? null : result.filePaths[0] ?? null;
	}
	throw new Error("Unsupported formula file picker mode.");
}

module.exports = { pickFormulaFile };
