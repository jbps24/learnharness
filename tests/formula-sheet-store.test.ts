import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import type { FormulaSheet } from "../src/core/contracts/formula-sheet.ts";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-formula-store-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { chatStore } = await import("../src/store/chats.ts");
const { subscribe } = await import("../src/core/events.ts");

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

function makeSheet(overrides: Partial<FormulaSheet> = {}): FormulaSheet {
	return {
		path: "/tmp/notes/formulas.md",
		enabled: true,
		language: "en",
		started: false,
		nextId: 2,
		handled: ["m1:q1"],
		entries: [
			{
				id: "f1",
				nodeId: "n1",
				title: "Eigenvalues",
				formulas: ["$\\det(A - \\lambda I) = 0$"],
				steps: ["Compute characteristic polynomial"],
				example: { source: "06.02.2026 A4b", text: "$\\lambda = 1, 2$" },
				exams: ["06.02.2026 A4b"],
			},
		],
		...overrides,
	};
}

describe("formula-sheet store", () => {
	// plan 049 part 3: ChatRecord.formulaSheet and ChatStore.setFormulaSheet round-trip
	it("stores FormulaSheet on ChatRecord and round-trips through getChat", () => {
		const chat = chatStore.createChat("Formula Store");
		const sheet = makeSheet();
		chatStore.setFormulaSheet(chat.id, sheet);
		const loaded = chatStore.getChat(chat.id);
		assert.deepEqual(loaded?.formulaSheet, sheet);
	});

	// plan 049 part 3: setFormulaSheet leaves updatedAt unchanged
	it("leaves updatedAt unchanged when setting formulaSheet", () => {
		const chat = chatStore.createChat("Formula UpdatedAt");
		const beforeUpdatedAt = chat.updatedAt;
		chatStore.setFormulaSheet(chat.id, makeSheet());
		const loaded = chatStore.getChat(chat.id);
		assert.equal(loaded?.updatedAt, beforeUpdatedAt);
	});

	// plan 049 part 3: setFormulaSheet emits chats-changed
	it("emits one chats-changed event on setFormulaSheet", () => {
		const chat = chatStore.createChat("Formula Emit");
		let count = 0;
		const unsubscribe = subscribe((event) => {
			if (event.type === "chats-changed") count += 1;
		});
		try {
			chatStore.setFormulaSheet(chat.id, makeSheet());
			assert.equal(count, 1);
		} finally {
			unsubscribe();
		}
	});

	// plan 049 part 3: setFormulaSheet throws Chat not found: <id>
	it("throws Chat not found for an unknown chat id", () => {
		assert.throws(
			() => chatStore.setFormulaSheet("chat_missing_123", makeSheet()),
			/Chat not found: chat_missing_123/,
		);
	});

	// plan 049 part 3: listChats builds summary.formulaSheet without path, entries, or handled
	it("builds ChatSummary.formulaSheet with only enabled, fileName, and optional error", () => {
		const withoutSheet = chatStore.createChat("No Sheet");
		const withSheet = chatStore.createChat("With Sheet");
		const withError = chatStore.createChat("With Error");

		chatStore.setFormulaSheet(withSheet.id, makeSheet({ path: "/Users/student/course/my-formulas.md", enabled: true }));
		chatStore.setFormulaSheet(withError.id, makeSheet({ path: "/Users/student/course/broken.md", enabled: false, error: "missing" }));

		const summaries = chatStore.listChats();
		const sNone = summaries.find((s) => s.id === withoutSheet.id);
		const sOk = summaries.find((s) => s.id === withSheet.id);
		const sErr = summaries.find((s) => s.id === withError.id);

		assert.equal(sNone?.formulaSheet, undefined);
		assert.deepEqual(sOk?.formulaSheet, { enabled: true, fileName: "my-formulas.md" });
		assert.deepEqual(Object.keys(sOk!.formulaSheet!).sort(), ["enabled", "fileName"]);
		assert.deepEqual(sErr?.formulaSheet, { enabled: false, fileName: "broken.md", error: "missing" });
		assert.deepEqual(Object.keys(sErr!.formulaSheet!).sort(), ["enabled", "error", "fileName"]);
	});
});
