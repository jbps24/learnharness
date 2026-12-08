import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import { runInNewContext } from "node:vm";

type Handler = (event: unknown, chatId: unknown) => Promise<void>;

/** Pull the real lh:open-formula-file handler out of main.cjs and run it against stubs. */
function fixture(options: { trusted?: boolean; sender?: boolean; ok?: boolean; throws?: boolean; secret?: string; json?: unknown }) {
	const main = readFileSync(new URL("../electron/main.cjs", import.meta.url), "utf8");
	const start = main.indexOf('ipcMain.handle("lh:open-formula-file", ') + 'ipcMain.handle("lh:open-formula-file", '.length;
	const end = main.indexOf("\n\t});", start) + 3;
	const source = main.slice(start, end);
	const opened: string[] = [];
	const fetched: string[] = [];
	const inits: ({ redirect?: string; headers?: Record<string, string> } | undefined)[] = [];
	const window = {};
	const handler = runInNewContext(`(${source})`, {
		trustedAppWindows: { has: (w: unknown) => (options.trusted ?? true) && w === window },
		BrowserWindow: { fromWebContents: () => window },
		trustedSender: () => options.sender ?? true,
		url: "http://localhost:3000/app",
		URL,
		path,
		HEADER: "x-learnharness-desktop",
		desktopAPISecret: options.secret ?? null,
		fetch: async (target: string, init?: { redirect?: string; headers?: Record<string, string> }) => {
			fetched.push(target);
			inits.push(init);
			if (options.throws) throw new Error("network error");
			return {
				ok: options.ok ?? true,
				json: async () => options.json,
			};
		},
		shell: { openPath: async (p: string) => { opened.push(p); } },
	}) as Handler;
	return { handler, opened, fetched, inits };
}

const enabledSheet = { formulaSheet: { enabled: true, fileName: "notes.md" }, path: "/course/notes.md" };

describe("lh:open-formula-file in main", () => {
	// plan 052 part 1: gets the path from GET /api/chats/<id>/formula-sheet and opens an enabled .md sheet
	it("opens an enabled sheet's absolute .md path and queries the chat's formula-sheet endpoint", async () => {
		const f = fixture({ json: enabledSheet });
		await f.handler({ sender: {} }, "chat 1");
		assert.deepEqual(f.opened, ["/course/notes.md"]);
		assert.deepEqual(f.fetched, ["http://localhost:3000/api/chats/chat%201/formula-sheet"]);
	});

	// plan 052 part 1: same request header and manual redirect as lh:open-course-file
	it("sends the desktop secret header with a manual redirect when a secret is set, and none when unset", async () => {
		const withSecret = fixture({ json: enabledSheet, secret: "s3cret" });
		await withSecret.handler({ sender: {} }, "chat-1");
		assert.equal(withSecret.inits[0]?.redirect, "manual");
		assert.equal(withSecret.inits[0]?.headers?.["x-learnharness-desktop"], "s3cret");

		const noSecret = fixture({ json: enabledSheet });
		await noSecret.handler({ sender: {} }, "chat-1");
		assert.equal(noSecret.inits[0]?.redirect, "manual");
		assert.equal(noSecret.inits[0]?.headers, undefined);
	});

	// plan 052 part 1: same trust checks and silent refusal as lh:open-course-file
	it("refuses a sender that fails the origin check or an untrusted window", async () => {
		const badSender = fixture({ json: enabledSheet, sender: false });
		await badSender.handler({ sender: {} }, "chat-1");
		assert.deepEqual(badSender.opened, []);
		assert.deepEqual(badSender.fetched, []);

		const untrusted = fixture({ json: enabledSheet, trusted: false });
		await untrusted.handler({ sender: {} }, "chat-1");
		assert.deepEqual(untrusted.opened, []);
		assert.deepEqual(untrusted.fetched, []);
	});

	// plan 052 part 1: refuses disabled or absent sheet
	it("refuses a sheet that is off or absent", async () => {
		const off = fixture({ json: { formulaSheet: { enabled: false, fileName: "notes.md" }, path: "/course/notes.md" } });
		await off.handler({ sender: {} }, "chat-1");
		assert.deepEqual(off.opened, []);

		const none = fixture({ json: { formulaSheet: null } });
		await none.handler({ sender: {} }, "chat-1");
		assert.deepEqual(none.opened, []);
	});

	// plan 052 part 1: calls shell.openPath only for an enabled sheet whose path is absolute and ends in .md
	it("refuses a relative or non-.md path", async () => {
		for (const p of ["notes.md", "./notes.md", "/course/notes.txt", "/course/notes.MD.bak", ""]) {
			const f = fixture({ json: { formulaSheet: { enabled: true, fileName: "notes" }, path: p } });
			await f.handler({ sender: {} }, "chat-1");
			assert.deepEqual(f.opened, [], `expected refusal for ${JSON.stringify(p)}`);
		}
	});

	// plan 052 part 1: refuses invalid chatId and failed requests
	it("refuses non-string or empty chatId and failed or throwing requests", async () => {
		const badArgs = fixture({ json: enabledSheet });
		await badArgs.handler({ sender: {} }, 1);
		await badArgs.handler({ sender: {} }, "");
		assert.deepEqual(badArgs.opened, []);
		assert.deepEqual(badArgs.fetched, []);

		const badRes = fixture({ json: enabledSheet, ok: false });
		await badRes.handler({ sender: {} }, "chat-1");
		assert.deepEqual(badRes.opened, []);

		const thrown = fixture({ throws: true });
		await thrown.handler({ sender: {} }, "chat-1");
		assert.deepEqual(thrown.opened, []);
	});
});
