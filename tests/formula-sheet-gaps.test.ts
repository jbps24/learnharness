import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import type { FormulaSheet } from "../src/core/contracts/formula-sheet.ts";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-formula-gaps-data-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { PATHS } = await import("../config.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { writeFormulaFile } = await import("../src/server/formula-file.ts");
const { stores } = await import("../src/server/stores.ts");
const { abortJob } = await import("../src/server/jobs.ts");
const { handleChatRequest, formulaSheetQueue } = await import("../src/server/chat-handler.ts");
const { subscribe } = await import("../src/core/events.ts");
const route = await import("../app/api/chats/[id]/formula-sheet/route.ts");

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

function makeSheet(filePath: string): FormulaSheet {
	return { path: filePath, enabled: true, language: "en", started: false, nextId: 1, handled: [], entries: [] };
}

describe("formula-sheet gaps", () => {
	it("keeps group and other permission bits when writing", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-fg-mode-"));
		try {
			const target = path.join(dir, "f.md");
			fs.writeFileSync(target, "# Old\n");
			fs.chmodSync(target, 0o644);
			writeFormulaFile(target, "# New\n", fs.statSync(target).mode);
			assert.equal(fs.statSync(target).mode & 0o777, 0o644);
			assert.equal(fs.readFileSync(target, "utf-8"), "# New\n");
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("reduces the summary path to a file name, for both separators, and falls back to the full path", () => {
		const names: Array<[string, string]> = [
			["/tmp/notes/formulas.md", "formulas.md"],
			["C:\\notes\\formulas.md", "formulas.md"],
			["/tmp/notes/", "/tmp/notes/"],
		];
		for (const [p, expected] of names) {
			const chat = chatStore.createChat("Summary name");
			chatStore.setFormulaSheet(chat.id, makeSheet(p));
			const summary = chatStore.listChats().find((c) => c.id === chat.id);
			assert.equal(summary?.formulaSheet?.fileName, expected);
		}
	});

	it("ends an aborted formula job as aborted, not failed", () => {
		const chat = chatStore.createChat("Abort activity");
		const job = stores.jobStore.createJob({
			kind: "pdf",
			chatId: chat.id,
			toolCallId: `formula-sheet:9:${chat.id}`,
			activity: "collecting formulas",
		});
		assert.deepEqual(abortJob(job.id), { ok: true });
		assert.equal(stores.jobStore.getJob(job.id)?.activity, "aborted");
	});

	it("answers File not found for a path inside the data folder whose folder is missing", async () => {
		const chat = chatStore.createChat("Missing folder");
		const target = path.join(PATHS.data, "no-such-folder-049", "f.md");
		const res = await route.PUT(
			new Request("http://localhost/x", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ enabled: true, path: target }),
			}),
			{ params: Promise.resolve({ id: chat.id }) },
		);
		assert.equal(res.status, 404);
		assert.deepEqual(await res.json(), { error: "File not found" });
	});

	it("does not kick the queue after a finished turn in a practice chat", async () => {
		const prevKey = process.env.OPENAI_API_KEY;
		process.env.OPENAI_API_KEY = "test-key";
		stores.settingsStore.writeSettings({
			version: 1,
			models: { strong: { model: { provider: "openai", id: "gpt-4o" } } },
		});
		const kicked: string[] = [];
		const originalKick = formulaSheetQueue.kick;
		formulaSheetQueue.kick = async (id: string) => {
			kicked.push(id);
		};
		try {
			const chat = stores.chatStore.createChat("Practice trigger", "practice");
			const settled = new Promise<void>((resolve) => {
				const unsub = subscribe((ev) => {
					if (ev.type === "turn-settled" && ev.chatId === chat.id) {
						unsub();
						resolve();
					}
				});
			});
			const res = await handleChatRequest(
				new Request("http://localhost/api/chat", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ chatId: chat.id, input: { type: "text", text: "hello" } }),
				}),
				(opts) => {
					const listeners = new Set<(ev: unknown) => void>();
					const state = { systemPrompt: "", tools: [], messages: [...opts.messages] };
					return {
						state,
						subscribe: (fn: (ev: unknown) => void) => {
							listeners.add(fn);
							return () => listeners.delete(fn);
						},
						continue: async () => {
							const reply = { id: "msg_pr", role: "assistant", content: [{ type: "text", text: "hi" }], stopReason: "stop" };
							state.messages.push(reply as never);
							for (const l of listeners) l({ type: "agent_end", messages: state.messages });
						},
						abort: () => {},
					} as never;
				},
			);
			assert.equal(res.status, 200);
			await settled;
			await new Promise((r) => setTimeout(r, 50));
			assert.deepEqual(kicked, []);
		} finally {
			formulaSheetQueue.kick = originalKick;
			if (prevKey === undefined) delete process.env.OPENAI_API_KEY;
			else process.env.OPENAI_API_KEY = prevKey;
		}
	});
});
