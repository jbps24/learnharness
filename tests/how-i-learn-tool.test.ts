import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { ChatRecord, CourseMaterial } from "../src/core/contracts.ts";
import { HOW_I_LEARN_ENTRY_CAP, HOW_I_LEARN_MAX_ENTRIES } from "../src/core/contracts/how-i-learn.ts";
import type { ChatStore, JobStore } from "../src/core/ports.ts";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-how-i-learn-tool-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { PATHS } = await import("../config.ts");
const { createTeacherTools } = await import("../src/agent/tools.ts");
const { practiceTools } = await import("../src/agent/tools/practice.ts");
const { composeInstructions } = await import("../src/agent/teacher-agent.ts");
const { applyHowILearn, readHowILearn } = await import("../src/server/how-i-learn.ts");

const STORE_FILE = path.join(PATHS.data, "how-i-learn.json");

function makeHarness(courseMaterial?: CourseMaterial) {
	const chatId = "chat_how_i_learn";
	const record: ChatRecord = {
		id: chatId,
		title: "Test",
		createdAt: "2026-12-12T00:00:00.000Z",
		updatedAt: "2026-12-12T00:00:00.000Z",
		messages: [],
		...(courseMaterial ? { courseMaterial } : {}),
	};

	const chatStore: ChatStore = {
		createChat: () => record,
		getChat: (id) => (id === chatId ? record : null),
		listChats: () => [],
		saveMessages: () => {},
		retireReply: () => { throw new Error("unused"); },
		saveImageSnapshot: () => {},
		saveTree: () => {},
		appendTurnUsage: () => {},
		appendExtractionUsage: () => {},
		saveSettings: () => {},
		renameChat: () => record,
		deleteChat: () => false,
		updateSideChats: () => null,
		getCourseMaterial: (id) => (id === chatId ? (record.courseMaterial ?? null) : null),
		setCourseMaterial: () => {},
		setFormulaSheet: () => {},
		setTeachingStyle: () => {},
		setArchived: () => { throw new Error("unused"); },
	};

	const teacher = createTeacherTools({
		chatId,
		chatStore,
		jobStore: { listJobs: () => [] } as unknown as JobStore,
		spawn: () => {},
		breaks: () => ({ enabled: false, intervalMinutes: 25, lengthMinutes: 5, resetMinutes: 10 }),
		now: () => 0,
	});

	const practice = practiceTools({
		chatId,
		chatStore,
	});

	return {
		teacherTool: teacher.how_i_learn,
		practiceTool: practice.how_i_learn,
	};
}

function resultText(result: { content: Array<{ type: string; text?: string }> }): string {
	return result.content.find((block) => block.type === "text")?.text ?? "";
}

beforeEach(() => {
	fs.rmSync(STORE_FILE, { force: true });
});

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

describe("how_i_learn tool", () => {
	// plan 059 part 2: always in lesson and practice tool sets (also when switched off) with verbatim description
	it("registers how_i_learn in both teacher and practice tool sets even when switched off", () => {
		const expectedDescription =
			'Keeps the learner\'s "How I learn" list current: general wishes about how they want to be taught and questioned, used in all their sessions. add: a new entry (text). change: replace entry id with text. remove: delete entry id. The learner sees every change in the chat and can edit the list. Write text in English.';

		const on = makeHarness();
		assert.ok(on.teacherTool);
		assert.ok(on.practiceTool);
		assert.equal(on.teacherTool.description, expectedDescription);
		assert.equal(on.practiceTool.description, expectedDescription);

		const off = makeHarness({ files: [], methods: [], conflicts: [], howILearnOff: true });
		assert.ok(off.teacherTool);
		assert.ok(off.practiceTool);
	});

	// plan 059 part 2: add, change, and remove actions with verbatim replies and details shape
	it("supports add, change, and remove with verbatim replies and details shape", async () => {
		const { teacherTool } = makeHarness();
		assert.ok(teacherTool);

		const added = await teacherTool.execute("c1", { action: "add", text: "  Give concrete\nexamples first  " });
		assert.equal(resultText(added), "Added e1.");
		assert.deepEqual(added.details, { action: "add", id: "e1", text: "Give concrete examples first" });
		assert.deepEqual(readHowILearn().entries, [{ id: "e1", text: "Give concrete examples first" }]);

		const changed = await teacherTool.execute("c2", { action: "change", id: "e1", text: "Start with numerical examples" });
		assert.equal(resultText(changed), "Changed e1.");
		assert.deepEqual(changed.details, {
			action: "change",
			id: "e1",
			text: "Start with numerical examples",
			previous: "Give concrete examples first",
		});
		assert.deepEqual(readHowILearn().entries, [{ id: "e1", text: "Start with numerical examples" }]);

		const removed = await teacherTool.execute("c3", { action: "remove", id: "e1" });
		assert.equal(resultText(removed), "Removed e1.");
		assert.deepEqual(removed.details, {
			action: "remove",
			id: "e1",
			previous: "Start with numerical examples",
		});
		assert.deepEqual(readHowILearn().entries, []);
	});

	// plan 059 part 2: exact error replies for unknown id, missing/empty text, >200 chars, and full list (20 entries)
	it("returns the exact error replies and enforces the 200-char and 20-entry caps", async () => {
		const { teacherTool } = makeHarness();
		assert.ok(teacherTool);

		const unknownRemove = await teacherTool.execute("c1", { action: "remove", id: "e99" });
		assert.equal(resultText(unknownRemove), "Unknown entry id: e99");

		const unknownChange = await teacherTool.execute("c2", { action: "change", id: "e99", text: "Something" });
		assert.equal(resultText(unknownChange), "Unknown entry id: e99");

		const missingTextAdd = await teacherTool.execute("c3", { action: "add" });
		assert.equal(resultText(missingTextAdd), "Text is required for add and change.");

		const emptyTextAdd = await teacherTool.execute("c4", { action: "add", text: "   \n  " });
		assert.equal(resultText(emptyTextAdd), "Text is required for add and change.");

		const okAtCap = await teacherTool.execute("c5", { action: "add", text: "a".repeat(HOW_I_LEARN_ENTRY_CAP) });
		assert.equal(resultText(okAtCap), "Added e1.");

		const missingTextChange = await teacherTool.execute("c6", { action: "change", id: "e1" });
		assert.equal(resultText(missingTextChange), "Text is required for add and change.");

		const tooLongAdd = await teacherTool.execute("c7", { action: "add", text: "b".repeat(HOW_I_LEARN_ENTRY_CAP + 1) });
		assert.equal(resultText(tooLongAdd), "Keep each entry under 200 characters.");

		const tooLongChange = await teacherTool.execute("c8", { action: "change", id: "e1", text: "b".repeat(HOW_I_LEARN_ENTRY_CAP + 1) });
		assert.equal(resultText(tooLongChange), "Keep each entry under 200 characters.");

		for (let i = 2; i <= HOW_I_LEARN_MAX_ENTRIES; i++) {
			const res = applyHowILearn({ action: "add", text: `Entry ${i}` });
			assert.equal(res.ok, true);
		}
		const fullAdd = await teacherTool.execute("c9", { action: "add", text: "Entry 21" });
		assert.equal(resultText(fullAdd), "The list is full (20 entries). Change or remove an entry first.");
	});

	// plan 059 part 2: refuses with the switched-off text when the chat has howILearnOff (lesson and practice)
	it("refuses without modifying the list when howILearnOff is true in lesson or practice", async () => {
		const { teacherTool, practiceTool } = makeHarness({
			files: [],
			methods: [],
			conflicts: [],
			howILearnOff: true,
		});
		assert.ok(teacherTool);
		assert.ok(practiceTool);

		const resTeacher = await teacherTool.execute("c1", { action: "add", text: "Use examples" });
		assert.equal(resultText(resTeacher), "How I learn is switched off in this chat.");
		assert.deepEqual(readHowILearn().entries, []);

		const resPractice = await practiceTool.execute("c2", { action: "add", text: "Use examples" });
		assert.equal(resultText(resPractice), "How I learn is switched off in this chat.");
		assert.deepEqual(readHowILearn().entries, []);
	});
});

describe("how-i-learn prompt section", () => {
	// plan 059 part 2: teacher and practice system prompts both contain the verbatim 32-how-i-learn.md section
	it("includes the verbatim How I learn section in both teacher and practice prompts", () => {
		const expectedSection = [
			"# How I learn — the learner's standing wishes",
			"",
			"The [How the learner learns] note lists how this learner wants to be taught and questioned, across all their sessions. Keep it current with how_i_learn:",
			"",
			'- Add an entry when the learner states a general wish about teaching or questioning ("give me concrete examples first", "ask me with numbers"), or when the same preference has shown clearly in at least three of their answers in this session (e.g. they solve example-based checks and stall on abstract ones).',
			"- Change an entry when the learner refines it; remove it when they contradict it.",
			"- Only general wishes about how to teach and question. Not subject content, not facts about this course or its exam (those belong in the Exam focus), not a one-off request about the current question.",
			"- Each entry is one short instruction to a teacher, in English, at most 200 characters, whatever language this chat uses. The list's language never changes the language you teach in.",
			"- Do not ask whether to save. Save and go on; the learner sees every change.",
		].join("\n");

		assert.ok(composeInstructions("teacher").includes(expectedSection));
		assert.ok(composeInstructions("practice").includes(expectedSection));
	});
});
