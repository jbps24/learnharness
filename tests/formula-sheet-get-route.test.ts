import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import type { FormulaSheet } from "../src/core/contracts/formula-sheet.ts";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-formula-get-data-"));
const TMP_OUTSIDE = fs.mkdtempSync(path.join(os.tmpdir(), "lh-formula-get-out-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { chatStore } = await import("../src/store/chats.ts");
const route = await import("../app/api/chats/[id]/formula-sheet/route.ts");

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
	fs.rmSync(TMP_OUTSIDE, { recursive: true, force: true });
});

function ctx(id: string): { params: Promise<{ id: string }> } {
	return { params: Promise.resolve({ id }) };
}

function getReq(id: string, query = ""): Request {
	return new Request(`http://localhost/api/chats/${id}/formula-sheet${query}`, { method: "GET" });
}

function makeSheet(filePath: string, overrides: Partial<FormulaSheet> = {}): FormulaSheet {
	return {
		path: filePath,
		enabled: true,
		language: "en",
		started: false,
		nextId: 1,
		handled: [],
		entries: [],
		...overrides,
	};
}

describe("formula-sheet GET route", () => {
	// plan 052 part 1: GET /api/chats/[id]/formula-sheet returns 404 for unknown chat
	it("returns 404 for an unknown chat", async () => {
		const res = await route.GET(getReq("chat_missing"), ctx("chat_missing"));
		assert.equal(res.status, 404);
	});

	// plan 052 part 1: GET returns { formulaSheet: null } for a practice chat
	it("returns { formulaSheet: null } for a practice chat", async () => {
		const practice = chatStore.createChat("Practice", "practice");
		const res = await route.GET(getReq(practice.id, "?text=1"), ctx(practice.id));
		assert.equal(res.status, 200);
		assert.deepEqual(await res.json(), { formulaSheet: null });
		assert.equal(chatStore.getChat(practice.id)?.formulaSheet, undefined);
	});

	// plan 052 part 1: GET returns { formulaSheet: null } when the chat has no sheet
	it("returns { formulaSheet: null } when there is no formula sheet", async () => {
		const chat = chatStore.createChat("No Sheet");
		const res = await route.GET(getReq(chat.id, "?text=1"), ctx(chat.id));
		assert.equal(res.status, 200);
		assert.deepEqual(await res.json(), { formulaSheet: null });
		assert.equal(chatStore.getChat(chat.id)?.formulaSheet, undefined);
	});

	// plan 052 part 1: GET returns { formulaSheet: summaryOf, path } for a disabled sheet without reading text
	it("returns summary and path without text when the sheet is off, even with ?text=1", async () => {
		const chat = chatStore.createChat("Sheet Off");
		const filePath = path.join(TMP_OUTSIDE, "off.md");
		fs.writeFileSync(filePath, "# Secret\n");
		const sheet = makeSheet(filePath, { enabled: false });
		chatStore.setFormulaSheet(chat.id, sheet);
		const before = structuredClone(chatStore.getChat(chat.id));

		const res = await route.GET(getReq(chat.id, "?text=1"), ctx(chat.id));
		assert.equal(res.status, 200);
		assert.deepEqual(await res.json(), {
			formulaSheet: { enabled: false, fileName: "off.md" },
			path: filePath,
		});
		assert.deepEqual(chatStore.getChat(chat.id), before);
		assert.equal(fs.readFileSync(filePath, "utf-8"), "# Secret\n");
	});

	// plan 052 part 1: GET returns { formulaSheet: summaryOf, path } without text when ?text=1 is omitted
	it("returns summary and path without text when ?text=1 is not set", async () => {
		const chat = chatStore.createChat("Summary Only");
		const filePath = path.join(TMP_OUTSIDE, "summary.md");
		fs.writeFileSync(filePath, "# Notes\n");
		chatStore.setFormulaSheet(chat.id, makeSheet(filePath, { enabled: true, error: "missing" }));
		const before = structuredClone(chatStore.getChat(chat.id));

		const res = await route.GET(getReq(chat.id), ctx(chat.id));
		assert.equal(res.status, 200);
		assert.deepEqual(await res.json(), {
			formulaSheet: { enabled: true, fileName: "summary.md", error: "missing" },
			path: filePath,
		});
		assert.deepEqual(chatStore.getChat(chat.id), before);
		assert.equal(fs.readFileSync(filePath, "utf-8"), "# Notes\n");
	});

	// plan 052 part 1: with ?text=1 and an enabled sheet, reads through readFormulaFile and returns text without writing or saving
	it("returns file text on ?text=1 for an enabled sheet without modifying the record or file", async () => {
		const chat = chatStore.createChat("Read Text");
		const filePath = path.join(TMP_OUTSIDE, "read.md");
		const content = "# Exam notes\n\n$x^2$\n";
		fs.writeFileSync(filePath, content);
		chatStore.setFormulaSheet(chat.id, makeSheet(filePath, { enabled: true }));
		const before = structuredClone(chatStore.getChat(chat.id));

		const res = await route.GET(getReq(chat.id, "?text=1"), ctx(chat.id));
		assert.equal(res.status, 200);
		assert.deepEqual(await res.json(), {
			formulaSheet: { enabled: true, fileName: "read.md" },
			path: filePath,
			text: content,
		});
		assert.deepEqual(chatStore.getChat(chat.id), before);
		assert.equal(fs.readFileSync(filePath, "utf-8"), content);
	});

	// plan 052 part 1: with ?text=1 and an enabled sheet, returns readError: "missing" | "failed" without writing or saving
	it('returns readError: "missing" or "failed" on ?text=1 without creating files or mutating the record', async () => {
		const missingChat = chatStore.createChat("Missing Read");
		const missingPath = path.join(TMP_OUTSIDE, "missing.md");
		chatStore.setFormulaSheet(missingChat.id, makeSheet(missingPath, { enabled: true }));
		const beforeMissing = structuredClone(chatStore.getChat(missingChat.id));

		const resMissing = await route.GET(getReq(missingChat.id, "?text=1"), ctx(missingChat.id));
		assert.equal(resMissing.status, 200);
		assert.deepEqual(await resMissing.json(), {
			formulaSheet: { enabled: true, fileName: "missing.md" },
			path: missingPath,
			readError: "missing",
		});
		assert.equal(fs.existsSync(missingPath), false);
		assert.deepEqual(chatStore.getChat(missingChat.id), beforeMissing);

		const badChat = chatStore.createChat("Bad Read");
		const badUtf8 = path.join(TMP_OUTSIDE, "bad-utf8.md");
		const rawBytes = Buffer.from([0xff, 0xfe, 0x00]);
		fs.writeFileSync(badUtf8, rawBytes);
		chatStore.setFormulaSheet(badChat.id, makeSheet(badUtf8, { enabled: true }));
		const beforeBad = structuredClone(chatStore.getChat(badChat.id));

		const resFailed = await route.GET(getReq(badChat.id, "?text=1"), ctx(badChat.id));
		assert.equal(resFailed.status, 200);
		assert.deepEqual(await resFailed.json(), {
			formulaSheet: { enabled: true, fileName: "bad-utf8.md" },
			path: badUtf8,
			readError: "failed",
		});
		assert.deepEqual(fs.readFileSync(badUtf8), rawBytes);
		assert.deepEqual(chatStore.getChat(badChat.id), beforeBad);
	});

	it("returns { formulaSheet: null } for a practice chat even when a formula sheet is stored", async () => {
		const practice = chatStore.createChat("Practice With Sheet", "practice");
		const filePath = path.join(TMP_OUTSIDE, "practice-sheet.md");
		fs.writeFileSync(filePath, "# Should not be returned\n");
		chatStore.setFormulaSheet(practice.id, makeSheet(filePath, { enabled: true }));
		const before = structuredClone(chatStore.getChat(practice.id));

		const res = await route.GET(getReq(practice.id, "?text=1"), ctx(practice.id));
		assert.equal(res.status, 200);
		assert.deepEqual(await res.json(), { formulaSheet: null });
		assert.deepEqual(chatStore.getChat(practice.id), before);
		assert.equal(fs.readFileSync(filePath, "utf-8"), "# Should not be returned\n");
	});
});
