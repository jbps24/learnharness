import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { ServerEvent } from "../src/core/events.ts";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-how-i-learn-store-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { PATHS } = await import("../config.ts");
const {
	HOW_I_LEARN_ENTRY_CAP,
	HOW_I_LEARN_MAX_ENTRIES,
	normalizeEntryText,
	subscribe,
	validateEntries,
} = await import("../src/core/index.ts");
const {
	applyHowILearn,
	readHowILearn,
	replaceHowILearn,
} = await import("../src/server/how-i-learn.ts");

const STORE_FILE = path.join(PATHS.data, "how-i-learn.json");

beforeEach(() => {
	fs.rmSync(STORE_FILE, { force: true });
});

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

describe("how-i-learn pure helpers", () => {
	// plan 059 part 1: constants HOW_I_LEARN_MAX_ENTRIES = 20 and HOW_I_LEARN_ENTRY_CAP = 200
	it("exports the configured entry count and character caps", () => {
		assert.equal(HOW_I_LEARN_MAX_ENTRIES, 20);
		assert.equal(HOW_I_LEARN_ENTRY_CAP, 200);
	});

	// plan 059 part 1: normalizeEntryText trims whitespace and collapses line breaks to one space
	it("normalizes entry text by trimming and collapsing line breaks to one space", () => {
		assert.equal(normalizeEntryText("  hello\nworld  "), "hello world");
		assert.equal(normalizeEntryText("first\r\n\r\nsecond\nthird"), "first second third");
		assert.equal(normalizeEntryText("  \n\r\n  "), "");
	});

	// plan 059 part 1: validateEntries accepts up to 20 entries of 1-200 chars and rejects violations with verbatim error texts
	it("validates entry lists against max count, empty text, and 200-character cap", () => {
		const valid = validateEntries([
			{ id: "e1", text: "  Keep proofs\nshort  " },
			{ text: "x".repeat(HOW_I_LEARN_ENTRY_CAP) },
		]);
		assert.deepEqual(valid, {
			ok: true,
			entries: [
				{ id: "e1", text: "Keep proofs short" },
				{ text: "x".repeat(HOW_I_LEARN_ENTRY_CAP) },
			],
		});

		const tooMany = Array.from({ length: HOW_I_LEARN_MAX_ENTRIES + 1 }, (_, i) => ({ text: `entry ${i}` }));
		assert.deepEqual(validateEntries(tooMany), {
			ok: false,
			error: "At most 20 entries.",
		});

		assert.deepEqual(validateEntries([{ text: "  \n  " }]), {
			ok: false,
			error: "Text is required for add and change.",
		});

		assert.deepEqual(validateEntries([{ text: "x".repeat(HOW_I_LEARN_ENTRY_CAP + 1) }]), {
			ok: false,
			error: "Keep each entry under 200 characters.",
		});
	});
});

describe("how-i-learn store", () => {
	// plan 059 part 1: missing, unreadable or invalid file -> empty list, revision 0, not overwritten
	it("returns empty list and revision 0 when missing or invalid without overwriting the file", () => {
		assert.deepEqual(readHowILearn(), { revision: 0, entries: [] });
		assert.equal(fs.existsSync(STORE_FILE), false);

		fs.mkdirSync(path.dirname(STORE_FILE), { recursive: true });
		fs.writeFileSync(STORE_FILE, "{corrupt json", "utf-8");
		assert.deepEqual(readHowILearn(), { revision: 0, entries: [] });
		assert.equal(fs.readFileSync(STORE_FILE, "utf-8"), "{corrupt json");

		fs.writeFileSync(STORE_FILE, JSON.stringify({ version: 2, revision: 5, entries: [] }), "utf-8");
		assert.deepEqual(readHowILearn(), { revision: 0, entries: [] });
		assert.equal(JSON.parse(fs.readFileSync(STORE_FILE, "utf-8")).version, 2);
	});

	// plan 059 part 1: applyHowILearn add writes version 1 JSON, assigns e1, bumps revision, normalizes text, and emits how-i-learn-changed
	it("adds entries, writes the store file, bumps revision, and emits how-i-learn-changed", () => {
		const events: ServerEvent[] = [];
		const off = subscribe((e) => {
			if (e.type === "how-i-learn-changed") events.push(e);
		});
		try {
			const res = applyHowILearn({ action: "add", text: "  Use concrete\nexamples first  " });
			assert.deepEqual(res, {
				ok: true,
				id: "e1",
				newText: "Use concrete examples first",
				revision: 1,
				entries: [{ id: "e1", text: "Use concrete examples first" }],
			});
			assert.equal(events.length, 1);

			const disk = JSON.parse(fs.readFileSync(STORE_FILE, "utf-8")) as {
				version: number;
				revision: number;
				entries: Array<{ id: string; text: string }>;
			};
			assert.deepEqual(disk, {
				version: 1,
				revision: 1,
				entries: [{ id: "e1", text: "Use concrete examples first" }],
			});
			assert.deepEqual(readHowILearn(), {
				revision: 1,
				entries: [{ id: "e1", text: "Use concrete examples first" }],
			});
		} finally {
			off();
		}
	});

	// plan 059 part 1: applyHowILearn add rejects empty text, > 200 chars, and > 20 entries with exact error texts
	it("enforces text required, 200-char cap, and 20-entry limit on add", () => {
		const events: ServerEvent[] = [];
		const off = subscribe((e) => {
			if (e.type === "how-i-learn-changed") events.push(e);
		});
		try {
			assert.deepEqual(applyHowILearn({ action: "add", text: "  \n " }), {
				ok: false,
				error: "Text is required for add and change.",
			});
			assert.deepEqual(applyHowILearn({ action: "add", text: "a".repeat(201) }), {
				ok: false,
				error: "Keep each entry under 200 characters.",
			});
			assert.equal(events.length, 0);

			for (let i = 1; i <= 20; i++) {
				const added = applyHowILearn({ action: "add", text: i === 20 ? "a".repeat(200) : `rule ${i}` });
				assert.equal(added.ok, true);
			}
			assert.equal(readHowILearn().revision, 20);
			assert.equal(events.length, 20);

			assert.deepEqual(applyHowILearn({ action: "add", text: "rule 21" }), {
				ok: false,
				error: "The list is full (20 entries). Change or remove an entry first.",
			});
			assert.equal(readHowILearn().revision, 20);
			assert.equal(events.length, 20);
		} finally {
			off();
		}
	});

	// plan 059 part 1: applyHowILearn change and remove return old/new text, bump revision, emit, and reject unknown id or invalid text
	it("changes and removes entries and returns verbatim errors on unknown id or invalid text", () => {
		const added = applyHowILearn({ action: "add", text: "Initial rule" });
		assert.equal(added.ok, true);

		const events: ServerEvent[] = [];
		const off = subscribe((e) => {
			if (e.type === "how-i-learn-changed") events.push(e);
		});
		try {
			assert.deepEqual(applyHowILearn({ action: "change", id: "e99", text: "Updated" }), {
				ok: false,
				error: "Unknown entry id: e99",
			});
			assert.deepEqual(applyHowILearn({ action: "remove", id: "e99" }), {
				ok: false,
				error: "Unknown entry id: e99",
			});
			assert.deepEqual(applyHowILearn({ action: "change", id: "e1", text: "   " }), {
				ok: false,
				error: "Text is required for add and change.",
			});
			assert.deepEqual(applyHowILearn({ action: "change", id: "e1", text: "b".repeat(201) }), {
				ok: false,
				error: "Keep each entry under 200 characters.",
			});
			assert.equal(events.length, 0);

			const changed = applyHowILearn({ action: "change", id: "e1", text: "  Updated\nrule  " });
			assert.deepEqual(changed, {
				ok: true,
				id: "e1",
				oldText: "Initial rule",
				newText: "Updated rule",
				revision: 2,
				entries: [{ id: "e1", text: "Updated rule" }],
			});

			const removed = applyHowILearn({ action: "remove", id: "e1" });
			assert.deepEqual(removed, {
				ok: true,
				id: "e1",
				oldText: "Updated rule",
				revision: 3,
				entries: [],
			});
			assert.equal(events.length, 2);
		} finally {
			off();
		}
	});

	// plan 059 part 1: ids e1, e2, ... next free number; an id is never reused while that entry exists
	it("assigns sequential ids and never reuses an id that still exists", () => {
		const a1 = applyHowILearn({ action: "add", text: "First" });
		const a2 = applyHowILearn({ action: "add", text: "Second" });
		const a3 = applyHowILearn({ action: "add", text: "Third" });
		assert.equal(a1.ok && a1.id, "e1");
		assert.equal(a2.ok && a2.id, "e2");
		assert.equal(a3.ok && a3.id, "e3");

		const removed = applyHowILearn({ action: "remove", id: "e2" });
		assert.equal(removed.ok, true);

		const a4 = applyHowILearn({ action: "add", text: "Fourth" });
		assert.equal(a4.ok, true);
		if (a4.ok) {
			assert.match(a4.id, /^e\d+$/);
			assert.notEqual(a4.id, "e1");
			assert.notEqual(a4.id, "e3");
		}
	});

	// plan 059 part 1: replaceHowILearn assigns new ids for rows without one, bumps revision, emits, and rejects conflicts or invalid lists
	it("replaces entries with revision check, assigns missing ids, and rejects conflicts and invalid inputs", () => {
		const first = replaceHowILearn(
			[{ text: "  First\nentry  " }, { id: "e3", text: "Existing id" }],
			0,
		);
		assert.equal(first.ok, true);
		if (first.ok) {
			assert.equal(first.revision, 1);
			assert.equal(first.entries.length, 2);
			assert.equal(first.entries[0]?.text, "First entry");
			assert.match(first.entries[0]?.id ?? "", /^e\d+$/);
			assert.notEqual(first.entries[0]?.id, "e3");
			assert.deepEqual(first.entries[1], { id: "e3", text: "Existing id" });
		}

		const events: ServerEvent[] = [];
		const off = subscribe((e) => {
			if (e.type === "how-i-learn-changed") events.push(e);
		});
		try {
			const conflict = replaceHowILearn([{ text: "Stale write" }], 0);
			assert.equal(conflict.ok, false);
			if (!conflict.ok) {
				assert.equal(conflict.error, "The list changed while you were editing. Close and reopen to see the new list.");
			}

			const tooMany = replaceHowILearn(
				Array.from({ length: 21 }, (_, i) => ({ text: `item ${i}` })),
				1,
			);
			assert.equal(tooMany.ok, false);
			if (!tooMany.ok) assert.equal(tooMany.error, "At most 20 entries.");

			const empty = replaceHowILearn([{ text: " \n " }], 1);
			assert.equal(empty.ok, false);
			if (!empty.ok) assert.equal(empty.error, "Text is required for add and change.");

			const tooLong = replaceHowILearn([{ text: "z".repeat(201) }], 1);
			assert.equal(tooLong.ok, false);
			if (!tooLong.ok) assert.equal(tooLong.error, "Keep each entry under 200 characters.");

			assert.equal(events.length, 0);
			assert.equal(readHowILearn().revision, 1);
		} finally {
			off();
		}
	});
});
