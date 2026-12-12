import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { HowILearnEntry } from "../src/core/contracts/how-i-learn.ts";
import { howILearnNotesFor } from "../src/core/index.ts";
import { failedResponseAtEnd, retryableReply } from "../src/core/input-events.ts";
import {
	nativeInputCause,
	newMessageId,
	newUserMessage,
	toLlmMessages,
	type LhMarkerMessage,
	type LhMessage,
} from "../src/core/native-messages.ts";
import { projectView } from "../src/core/view.ts";
import { spanKeyOf } from "../src/server/unit-cut.ts";

function okAssistant(text: string, id = newMessageId()): LhMessage {
	return {
		id,
		role: "assistant",
		content: [{ type: "text", text }],
		stopReason: "stop",
		timestamp: 20,
	} as never;
}

function failedAssistant(id = newMessageId()): LhMessage {
	return {
		id,
		role: "assistant",
		content: [],
		stopReason: "error",
		errorMessage: "boom",
		timestamp: 20,
	} as never;
}

function lessonRecordMarker(firstKeptMessageId: string): LhMarkerMessage {
	return {
		id: newMessageId(),
		role: "custom",
		customType: "lesson-record",
		content: "[LESSON RECORD]",
		display: true,
		details: {
			firstKeptMessageId,
			finishedUnitIds: ["u1"],
			currentUnitId: "u2",
			judgment: { learnerWide: "", commitments: "", nodes: {} },
			at: "2026-12-12T00:00:00.000Z",
		},
		timestamp: 50,
	};
}

function compactionMarker(firstKeptMessageId: string): LhMarkerMessage {
	return {
		id: newMessageId(),
		role: "custom",
		customType: "compaction",
		content: "[COMPACTION]",
		display: true,
		details: {
			firstKeptMessageId,
			tokensBefore: 1000,
			summary: "Summary",
		},
		timestamp: 50,
	};
}

const SAMPLE_ENTRIES: HowILearnEntry[] = [
	{ id: "e1", text: "Give concrete examples first" },
	{ id: "e2", text: "Ask me with numbers" },
];

describe("howILearnNotesFor", () => {
	// plan 059 part 2: first send in teaching and practice uses the verbatim note format
	it("emits the verbatim note on first send for both teach and practice", () => {
		const expectedContent = [
			"[How the learner learns] How this learner wants to be taught and questioned, collected across all their sessions:",
			"- e1: Give concrete examples first",
			"- e2: Ask me with numbers",
			"Follow it wherever nothing more specific says otherwise: what the learner says in this chat, a [Course method], an [Exam pattern] or the [Exam focus] wins. The list's language never sets this chat's language: keep teaching in the language this chat uses. Keep it current with how_i_learn.",
		].join("\n");

		for (const kind of ["teach", "practice"] as const) {
			const notes = howILearnNotesFor([], SAMPLE_ENTRIES, false, kind);
			assert.equal(notes.length, 1);
			const note = notes[0]!;
			assert.equal(note.customType, "how-i-learn");
			assert.equal(note.display, false);
			assert.equal(note.content, expectedContent);
			assert.equal(typeof (note.details as { text?: unknown } | null)?.text, "string");
			assert.deepEqual(toLlmMessages([note]), [
				{ role: "user", content: [{ type: "text", text: note.content }], timestamp: note.timestamp },
			]);
		}
	});

	// plan 059 part 2: no resend while the newest how-i-learn marker in live projection carries the same text
	it("does not resend while the same how-i-learn marker is live", () => {
		const first = howILearnNotesFor([], SAMPLE_ENTRIES, false, "teach");
		assert.equal(first.length, 1);
		assert.deepEqual(howILearnNotesFor(first, SAMPLE_ENTRIES, false, "teach"), []);
		assert.deepEqual(howILearnNotesFor(first, SAMPLE_ENTRIES, false, "practice"), []);
	});

	// plan 059 part 2: resends after a unit cut or compaction drops the marker from projectionHeads
	it("resends after a lesson-record or compaction cut drops the marker from projectionHeads", () => {
		const first = howILearnNotesFor([], SAMPLE_ENTRIES, false, "teach");
		assert.equal(first.length, 1);

		const keptAfterUnit = newUserMessage("next unit");
		const afterUnitCut = howILearnNotesFor(
			[...first, keptAfterUnit, lessonRecordMarker(keptAfterUnit.id)],
			SAMPLE_ENTRIES,
			false,
			"teach",
		);
		assert.equal(afterUnitCut.length, 1);
		assert.equal(afterUnitCut[0]!.content, first[0]!.content);

		const keptAfterCompact = newUserMessage("continue");
		const afterCompaction = howILearnNotesFor(
			[...first, keptAfterCompact, compactionMarker(keptAfterCompact.id)],
			SAMPLE_ENTRIES,
			false,
			"practice",
		);
		assert.equal(afterCompaction.length, 1);
		assert.equal(afterCompaction[0]!.content, first[0]!.content);
	});

	// plan 059 part 2: changed list resends when newest marker carries other text (including A -> B -> A)
	it("resends when entries change, reorder, or return A -> B -> A", () => {
		const first = howILearnNotesFor([], SAMPLE_ENTRIES, false, "teach");
		assert.equal(first.length, 1);

		const updated: HowILearnEntry[] = [
			{ id: "e1", text: "Give concrete examples first" },
			{ id: "e2", text: "Keep derivations short" },
		];
		const second = howILearnNotesFor(first, updated, false, "teach");
		assert.equal(second.length, 1);
		assert.match(second[0]!.content, /- e2: Keep derivations short/);
		assert.deepEqual(howILearnNotesFor([...first, ...second], updated, false, "teach"), []);

		const backToFirst = howILearnNotesFor([...first, ...second], SAMPLE_ENTRIES, false, "teach");
		assert.equal(backToFirst.length, 1);
		assert.equal(backToFirst[0]!.content, first[0]!.content);
	});

	// plan 059 part 2: switched off while a marker is live -> switched-off removal note once
	it("emits the switched-off removal note once when switched off while live, and resends if switched back on", () => {
		const first = howILearnNotesFor([], SAMPLE_ENTRIES, false, "teach");
		assert.equal(first.length, 1);

		const offNote = howILearnNotesFor(first, SAMPLE_ENTRIES, true, "teach");
		assert.equal(offNote.length, 1);
		assert.equal(offNote[0]!.customType, "how-i-learn");
		assert.equal(offNote[0]!.display, false);
		assert.equal(
			offNote[0]!.content,
			"[How the learner learns] The learner switched this off for this chat. Do not follow the earlier list here and do not call how_i_learn.",
		);

		// Sent once: subsequent calls while still off emit nothing.
		assert.deepEqual(howILearnNotesFor([...first, ...offNote], SAMPLE_ENTRIES, true, "teach"), []);

		// Switched back on with non-empty list: resends the list note.
		const backOn = howILearnNotesFor([...first, ...offNote], SAMPLE_ENTRIES, false, "teach");
		assert.equal(backOn.length, 1);
		assert.equal(backOn[0]!.content, first[0]!.content);
	});

	// plan 059 part 2: list emptied while a marker is live -> emptied note once
	it("emits the emptied note once when the list becomes empty while live, and resends when populated again", () => {
		const first = howILearnNotesFor([], SAMPLE_ENTRIES, false, "teach");
		assert.equal(first.length, 1);

		const emptied = howILearnNotesFor(first, [], false, "teach");
		assert.equal(emptied.length, 1);
		assert.equal(emptied[0]!.customType, "how-i-learn");
		assert.equal(emptied[0]!.display, false);
		assert.equal(
			emptied[0]!.content,
			"[How the learner learns] The list is empty now. Teach and question as before.",
		);

		// Sent once: subsequent calls while still empty emit nothing.
		assert.deepEqual(howILearnNotesFor([...first, ...emptied], [], false, "teach"), []);

		// List populated again: sends the list note.
		const repopulated = howILearnNotesFor([...first, ...emptied], [{ id: "e3", text: "Use diagrams" }], false, "teach");
		assert.equal(repopulated.length, 1);
		assert.match(repopulated[0]!.content, /- e3: Use diagrams/);
	});

	// plan 059 part 2: nothing when off from the start, empty from the start, or after a cut dropped the marker
	it("emits nothing when off or empty without a live marker", () => {
		assert.deepEqual(howILearnNotesFor([], SAMPLE_ENTRIES, true, "teach"), []);
		assert.deepEqual(howILearnNotesFor([], SAMPLE_ENTRIES, true, "practice"), []);
		assert.deepEqual(howILearnNotesFor([], [], false, "teach"), []);
		assert.deepEqual(howILearnNotesFor([], [], true, "teach"), []);

		const first = howILearnNotesFor([], SAMPLE_ENTRIES, false, "teach");
		const kept = newUserMessage("next unit");
		const afterCut = [...first, kept, lessonRecordMarker(kept.id)];
		assert.deepEqual(howILearnNotesFor(afterCut, SAMPLE_ENTRIES, true, "teach"), []);
		assert.deepEqual(howILearnNotesFor(afterCut, [], false, "teach"), []);
	});

	// plan 059 part 2: register how-i-learn wherever wire-only markers are listed and render nothing in view.ts
	it("treats how-i-learn as wire-only neutral in nativeInputCause, failedResponseAtEnd, retryableReply, spanKeyOf, and projectView", () => {
		const notes = howILearnNotesFor([], SAMPLE_ENTRIES, false, "teach");
		assert.equal(notes.length, 1);
		const note = notes[0]!;

		assert.equal(nativeInputCause(note, []), "neutral");

		const user = newUserMessage("hi");
		const err = failedAssistant();
		assert.equal(failedResponseAtEnd([user, err, note])?.id, err.id);

		const ok = okAssistant("reply");
		assert.deepEqual(retryableReply([user, ok, note]), [ok.id]);

		const tail = newUserMessage("next");
		assert.equal(
			spanKeyOf([user, err, tail], 0, 3, "rec_1"),
			spanKeyOf([user, note, err, tail], 0, 4, "rec_1"),
		);

		const view = projectView([user, note]);
		assert.equal(view.length, 1);
		assert.equal(view[0]!.id, user.id);
	});
});
