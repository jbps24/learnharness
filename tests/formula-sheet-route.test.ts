import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import type { FormulaSheet } from "../src/core/contracts/formula-sheet.ts";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-formula-route-data-"));
const TMP_OUTSIDE = fs.mkdtempSync(path.join(os.tmpdir(), "lh-formula-route-out-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { PATHS } = await import("../config.ts");
const { chatStore } = await import("../src/store/chats.ts");
const route = await import("../app/api/chats/[id]/formula-sheet/route.ts");

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
	fs.rmSync(TMP_OUTSIDE, { recursive: true, force: true });
});

function ctx(id: string): { params: Promise<{ id: string }> } {
	return { params: Promise.resolve({ id }) };
}

function putReq(id: string, body: unknown): Request {
	return new Request(`http://localhost/api/chats/${id}/formula-sheet`, {
		method: "PUT",
		headers: { "Content-Type": "application/json" },
		body: typeof body === "string" ? body : JSON.stringify(body),
	});
}

describe("formula-sheet route", () => {
	// plan 049 part 3: route returns 404 Not found for unknown chat
	it("returns 404 Not found for an unknown chat", async () => {
		const res = await route.PUT(putReq("chat_missing", { enabled: false }), ctx("chat_missing"));
		assert.equal(res.status, 404);
		assert.deepEqual(await res.json(), { error: "Not found" });
	});

	// plan 049 part 3: route returns 400 for practice chat
	it("returns 400 for a practice chat", async () => {
		const practice = chatStore.createChat("Practice", "practice");
		const res = await route.PUT(putReq(practice.id, { enabled: false }), ctx(practice.id));
		assert.equal(res.status, 400);
		assert.deepEqual(await res.json(), { error: "Practice chats have no formula file." });
	});

	// plan 049 part 3: route returns 400 Expected { enabled: boolean, path?: string, create?: boolean }
	it("returns 400 for malformed bodies", async () => {
		const chat = chatStore.createChat("Bad Body");
		for (const body of ["{not json", null, [], {}, { enabled: "yes" }, { enabled: true, path: 123 }, { enabled: true, create: "yes" }]) {
			const res = await route.PUT(putReq(chat.id, body), ctx(chat.id));
			assert.equal(res.status, 400);
			assert.deepEqual(await res.json(), { error: "Expected { enabled: boolean, path?: string, create?: boolean }" });
		}
	});

	// plan 049 part 3: route { enabled: false } with no sheet yet returns 200 with null
	it("returns 200 with formulaSheet: null when disabling with no sheet yet", async () => {
		const chat = chatStore.createChat("Disable Empty");
		const res = await route.PUT(putReq(chat.id, { enabled: false }), ctx(chat.id));
		assert.equal(res.status, 200);
		assert.deepEqual(await res.json(), { formulaSheet: null });
	});

	// plan 049 part 3: route { enabled: false } disables and keeps everything else
	it("disables an existing sheet while keeping path, entries, and handled", async () => {
		const chat = chatStore.createChat("Disable Keep");
		const filePath = path.join(TMP_OUTSIDE, "keep.md");
		const sheet: FormulaSheet = {
			path: filePath,
			enabled: true,
			language: "en",
			started: true,
			nextId: 2,
			handled: ["m1:q1"],
			entries: [
				{
					id: "f1",
					nodeId: "n1",
					title: "Rule",
					formulas: ["$a=b$"],
					steps: ["Step"],
					example: { source: "Exam", text: "1" },
					exams: ["Exam"],
					written: "fp1",
				},
			],
		};
		chatStore.setFormulaSheet(chat.id, sheet);

		const res = await route.PUT(putReq(chat.id, { enabled: false }), ctx(chat.id));
		assert.equal(res.status, 200);
		assert.deepEqual(await res.json(), { formulaSheet: { enabled: false, fileName: "keep.md" } });

		const saved = chatStore.getChat(chat.id)?.formulaSheet;
		assert.equal(saved?.enabled, false);
		assert.equal(saved?.path, filePath);
		assert.deepEqual(saved?.handled, ["m1:q1"]);
		assert.equal(saved?.entries.length, 1);
	});

	// plan 049 part 3: route rejects invalid or data-folder paths with 400 Choose a .md file outside the app's data folder.
	it("rejects missing path, relative path, non-.md path, and paths inside PATHS.data", async () => {
		const chat = chatStore.createChat("Path Validation");
		fs.mkdirSync(PATHS.data, { recursive: true });
		const insideFile = path.join(PATHS.data, "inside.md");
		fs.writeFileSync(insideFile, "");
		const symlinkToInside = path.join(TMP_OUTSIDE, "link-inside.md");
		fs.symlinkSync(insideFile, symlinkToInside);

		for (const body of [
			{ enabled: true },
			{ enabled: true, path: "relative/formulas.md" },
			{ enabled: true, path: path.join(TMP_OUTSIDE, "notes.txt") },
			{ enabled: true, path: insideFile },
			{ enabled: true, path: symlinkToInside },
		]) {
			const res = await route.PUT(putReq(chat.id, body), ctx(chat.id));
			assert.equal(res.status, 400);
			assert.deepEqual(await res.json(), { error: "Choose a .md file outside the app's data folder." });
		}
	});

	// plan 049 part 3: route returns 404 File not found when missing
	it("returns 404 File not found when the file is missing and create is not true", async () => {
		const chat = chatStore.createChat("Missing File");
		const res = await route.PUT(putReq(chat.id, { enabled: true, path: path.join(TMP_OUTSIDE, "absent.md") }), ctx(chat.id));
		assert.equal(res.status, 404);
		assert.deepEqual(await res.json(), { error: "File not found" });
	});

	// plan 049 part 3: route returns 400 This file can't be used. for non-regular or non-UTF-8 file
	it("returns 400 This file can't be used. for a directory or non-UTF-8 file", async () => {
		const chat = chatStore.createChat("Unusable File");
		const dirAsMd = path.join(TMP_OUTSIDE, "dir.md");
		fs.mkdirSync(dirAsMd);
		const badUtf8 = path.join(TMP_OUTSIDE, "bad-utf8.md");
		fs.writeFileSync(badUtf8, Buffer.from([0xff, 0xfe, 0x00]));

		for (const p of [dirAsMd, badUtf8]) {
			const res = await route.PUT(putReq(chat.id, { enabled: true, path: p }), ctx(chat.id));
			assert.equal(res.status, 400);
			assert.deepEqual(await res.json(), { error: "This file can't be used." });
		}
	});

	// plan 049 part 3: route create: true creates empty file when missing and never empties existing file
	it("creates an empty file with create: true when missing, and never empties an existing file", async () => {
		const chat = chatStore.createChat("Create File");
		const createdPath = path.join(TMP_OUTSIDE, "created.md");
		const res1 = await route.PUT(putReq(chat.id, { enabled: true, path: createdPath, create: true }), ctx(chat.id));
		assert.equal(res1.status, 200);
		assert.deepEqual(await res1.json(), { formulaSheet: { enabled: true, fileName: "created.md" } });
		assert.equal(fs.readFileSync(createdPath, "utf-8"), "");

		const existingPath = path.join(TMP_OUTSIDE, "existing.md");
		fs.writeFileSync(existingPath, "# My Notes\n");
		const res2 = await route.PUT(putReq(chat.id, { enabled: true, path: existingPath, create: true }), ctx(chat.id));
		assert.equal(res2.status, 200);
		assert.equal(fs.readFileSync(existingPath, "utf-8"), "# My Notes\n");
	});

	// plan 049 part 3: route without path uses the stored path
	it("uses the stored path when path is omitted", async () => {
		const chat = chatStore.createChat("Stored Path");
		const filePath = path.join(TMP_OUTSIDE, "stored.md");
		fs.writeFileSync(filePath, "");
		chatStore.setFormulaSheet(chat.id, {
			path: filePath,
			enabled: false,
			language: "en",
			started: false,
			nextId: 1,
			handled: [],
			entries: [],
		});

		const res = await route.PUT(putReq(chat.id, { enabled: true }), ctx(chat.id));
		assert.equal(res.status, 200);
		assert.deepEqual(await res.json(), { formulaSheet: { enabled: true, fileName: "stored.md" } });
		assert.equal(chatStore.getChat(chat.id)?.formulaSheet?.enabled, true);
	});

	// plan 049 part 3: route file without block resets started, written, frozen, and clears error
	it("resets started, strips written and frozen, and clears error when picking a file without this chat's block", async () => {
		const chat = chatStore.createChat("New File State");
		const newFile = path.join(TMP_OUTSIDE, "fresh.md");
		fs.writeFileSync(newFile, "# Empty\n");
		chatStore.setFormulaSheet(chat.id, {
			path: path.join(TMP_OUTSIDE, "old.md"),
			enabled: false,
			language: "en",
			started: true,
			nextId: 2,
			handled: ["m1:q1"],
			error: "missing",
			entries: [
				{
					id: "f1",
					nodeId: "n1",
					title: "Rule",
					formulas: ["$a$"],
					steps: ["s"],
					example: { source: "Ex", text: "1" },
					exams: ["Ex"],
					written: "fp1",
					frozen: "edited",
				},
			],
		});

		const res = await route.PUT(putReq(chat.id, { enabled: true, path: newFile }), ctx(chat.id));
		assert.equal(res.status, 200);
		const saved = chatStore.getChat(chat.id)!.formulaSheet!;
		assert.equal(saved.started, false);
		assert.equal(saved.error, undefined);
		assert.equal(saved.entries[0]?.written, undefined);
		assert.equal(saved.entries[0]?.frozen, undefined);
	});

	// plan 049 part 3: enabling kicks the queue — entries of a new file after an old one are written to it
	it("kicks the queue after enabling, so a new file gets all entries", async () => {
		const chat = chatStore.createChat("Kick On Enable");
		chatStore.saveTree(chat.id, { version: 1, nodes: [{ id: "n1", title: "Eigenvalues" }], edges: [] });
		const newFile = path.join(TMP_OUTSIDE, "kicked.md");
		fs.writeFileSync(newFile, "# Empty\n");
		chatStore.setFormulaSheet(chat.id, {
			path: path.join(TMP_OUTSIDE, "old-kicked.md"),
			enabled: false,
			language: "en",
			started: true,
			nextId: 2,
			handled: [],
			entries: [
				{
					id: "f1",
					nodeId: "n1",
					title: "Kicked Entry",
					formulas: ["$a$"],
					steps: ["s"],
					example: { source: "Ex", text: "1" },
					exams: ["Ex"],
					written: "fp1",
				},
			],
		});

		const res = await route.PUT(putReq(chat.id, { enabled: true, path: newFile }), ctx(chat.id));
		assert.equal(res.status, 200);
		for (let i = 0; i < 100 && !fs.readFileSync(newFile, "utf-8").includes("Kicked Entry"); i++) {
			await new Promise((r) => setTimeout(r, 20));
		}
		assert.match(fs.readFileSync(newFile, "utf-8"), /Kicked Entry/);
	});

	// plan 049 part 3: route file with block keeps state, sets started: true, and clears error
	it("keeps written and frozen states, sets started: true, and clears error when re-picking a file with this chat's block", async () => {
		const chat = chatStore.createChat("Moved File State");
		const movedFile = path.join(TMP_OUTSIDE, "moved.md");
		fs.writeFileSync(movedFile, `<!-- lh:formulas ${chat.id} -->\n<!-- /lh:formulas ${chat.id} -->\n`);
		chatStore.setFormulaSheet(chat.id, {
			path: path.join(TMP_OUTSIDE, "gone.md"),
			enabled: false,
			language: "en",
			started: false,
			nextId: 3,
			handled: ["m1:q1"],
			error: "missing",
			entries: [
				{
					id: "f1",
					nodeId: "n1",
					title: "Edited",
					formulas: ["$a$"],
					steps: ["s"],
					example: { source: "Ex", text: "1" },
					exams: ["Ex"],
					written: "fp1",
					frozen: "edited",
				},
				{
					id: "f2",
					nodeId: "n1",
					title: "Deleted",
					formulas: ["$b$"],
					steps: ["s"],
					example: { source: "Ex", text: "2" },
					exams: ["Ex"],
					written: "fp2",
					frozen: "deleted",
				},
			],
		});

		const res = await route.PUT(putReq(chat.id, { enabled: true, path: movedFile }), ctx(chat.id));
		assert.equal(res.status, 200);
		const saved = chatStore.getChat(chat.id)!.formulaSheet!;
		assert.equal(saved.started, true);
		assert.equal(saved.error, undefined);
		assert.equal(saved.entries[0]?.written, "fp1");
		assert.equal(saved.entries[0]?.frozen, "edited");
		assert.equal(saved.entries[1]?.written, "fp2");
		assert.equal(saved.entries[1]?.frozen, "deleted");
	});
});
