import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CourseMaterial } from "../src/core/contracts/course.ts";
import { EXAM_FOCUS_CAP } from "../src/core/contracts/course.ts";
import { examFocusNotesFor } from "../src/core/index.ts";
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

function emptyMaterial(examFocus?: string): CourseMaterial {
	return {
		files: [],
		methods: [],
		conflicts: [],
		...(examFocus !== undefined ? { examFocus } : {}),
	};
}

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
			at: "2026-11-27T00:00:00.000Z",
		},
		timestamp: 50,
	};
}

describe("examFocusNotesFor", () => {
	// plan 025 part 1: EXAM_FOCUS_CAP is 1_500
	it("exports EXAM_FOCUS_CAP = 1_500", () => {
		assert.equal(EXAM_FOCUS_CAP, 1_500);
	});

	// plan 025 part 1: first send in teaching uses verbatim teaching note with trimmed text
	it("emits the verbatim teaching note on first send and trims whitespace", () => {
		const notes = examFocusNotesFor([], emptyMaterial("  Spectral theorem and proofs  "), "teach");
		assert.equal(notes.length, 1);
		const note = notes[0]!;
		assert.equal(note.customType, "exam-focus");
		assert.equal(note.display, false);
		assert.equal(
			note.content,
			'[Exam focus] What the learner\'s exam focuses on, in their words: "Spectral theorem and proofs". Teach toward it from here on: build and explain what it names as central, and shape your checks like the exam asks. It sets emphasis and question style; a [Course method] still sets the route. If it needs a node the plan lacks, add it to a later unit; otherwise keep the plan.',
		);
		assert.deepEqual(toLlmMessages([note]), [
			{ role: "user", content: [{ type: "text", text: note.content }], timestamp: note.timestamp },
		]);
	});

	// plan 025 part 1: practice note uses verbatim practice text
	it("emits the verbatim practice note when kind is practice", () => {
		const notes = examFocusNotesFor([], emptyMaterial("Short computational exercises"), "practice");
		assert.equal(notes.length, 1);
		const note = notes[0]!;
		assert.equal(note.customType, "exam-focus");
		assert.equal(note.display, false);
		assert.equal(
			note.content,
			'[Exam focus] What the learner\'s exam focuses on, in their words: "Short computational exercises". Shape problems like the exam asks, within the [Exam pattern] shapes where they exist. A [Course method] still sets the route.',
		);
	});

	// plan 025 part 1: no resend while newest exam-focus marker in live projection carries the same text
	it("does not resend while the same exam-focus marker is live", () => {
		const material = emptyMaterial("Spectral theorem");
		const first = examFocusNotesFor([], material, "teach");
		assert.equal(first.length, 1);
		assert.deepEqual(examFocusNotesFor(first, material, "teach"), []);
		// plan 025 part 1: the text is trimmed, so whitespace-only differences do not resend
		assert.deepEqual(examFocusNotesFor(first, emptyMaterial("  Spectral theorem  "), "teach"), []);
	});

	// plan 025 part 1: resend after a cut drops the live exam-focus marker
	it("resends after a lesson-record cut drops the exam-focus marker from projectionHeads", () => {
		const material = emptyMaterial("Spectral theorem");
		const first = examFocusNotesFor([], material, "teach");
		assert.equal(first.length, 1);
		const kept = newUserMessage("next unit");
		const transcript = [...first, kept, lessonRecordMarker(kept.id)];
		const afterCut = examFocusNotesFor(transcript, material, "teach");
		assert.equal(afterCut.length, 1);
		assert.equal(afterCut[0]!.content, first[0]!.content);
	});

	// plan 025 part 1: changed text resends when newest exam-focus marker carries other text
	it("resends when examFocus changes to new text", () => {
		const first = examFocusNotesFor([], emptyMaterial("Spectral theorem"), "teach");
		assert.equal(first.length, 1);
		const second = examFocusNotesFor(first, emptyMaterial("Jordan normal form"), "teach");
		assert.equal(second.length, 1);
		assert.match(second[0]!.content, /"Jordan normal form"/);
		assert.deepEqual(examFocusNotesFor([...first, ...second], emptyMaterial("Jordan normal form"), "teach"), []);
	});

	// plan 025 part 1: only the newest exam-focus marker counts, so A -> B -> A sends again
	it("resends when examFocus changes A -> B -> A", () => {
		const a = examFocusNotesFor([], emptyMaterial("Spectral theorem"), "teach");
		const b = examFocusNotesFor(a, emptyMaterial("Jordan normal form"), "teach");
		assert.equal(b.length, 1);
		const back = examFocusNotesFor([...a, ...b], emptyMaterial("Spectral theorem"), "teach");
		assert.equal(back.length, 1);
		assert.match(back[0]!.content, /"Spectral theorem"/);
	});

	// plan 025 part 1: a focus set again after the removal note is newest-marker different, so it sends
	it("resends when examFocus is re-added after removal", () => {
		const a = examFocusNotesFor([], emptyMaterial("Spectral theorem"), "teach");
		const removal = examFocusNotesFor(a, emptyMaterial(""), "teach");
		assert.equal(removal.length, 1);
		const again = examFocusNotesFor([...a, ...removal], emptyMaterial("Spectral theorem"), "teach");
		assert.equal(again.length, 1);
		assert.match(again[0]!.content, /"Spectral theorem"/);
	});

	// plan 025 part 1: the removal note needs a focus marker live in the projection; one dropped by a cut sends nothing
	it("emits nothing for a cleared focus when the marker was dropped by a cut", () => {
		const first = examFocusNotesFor([], emptyMaterial("Spectral theorem"), "teach");
		const kept = newUserMessage("next unit");
		const transcript = [...first, kept, lessonRecordMarker(kept.id)];
		assert.deepEqual(examFocusNotesFor(transcript, emptyMaterial(""), "teach"), []);
		assert.deepEqual(examFocusNotesFor(transcript, emptyMaterial(undefined), "teach"), []);
	});

	// plan 025 part 1: removal note is due once when text is cleared while a focus marker is live
	it("emits the removal note once when examFocus is cleared while a focus marker is live", () => {
		const first = examFocusNotesFor([], emptyMaterial("Spectral theorem"), "teach");
		assert.equal(first.length, 1);

		const removal = examFocusNotesFor(first, emptyMaterial(""), "teach");
		assert.equal(removal.length, 1);
		assert.equal(removal[0]!.customType, "exam-focus");
		assert.equal(removal[0]!.display, false);
		assert.equal(
			removal[0]!.content,
			"[Exam focus] The learner removed the exam focus. Teach and check as before.",
		);

		assert.deepEqual(examFocusNotesFor([...first, ...removal], emptyMaterial(undefined), "teach"), []);
	});

	// plan 025 part 1: nothing without focus (undefined, empty, or whitespace-only) and no live focus marker
	it("returns nothing when material is undefined or examFocus is absent/empty without a live marker", () => {
		assert.deepEqual(examFocusNotesFor([], undefined, "teach"), []);
		assert.deepEqual(examFocusNotesFor([], emptyMaterial(undefined), "teach"), []);
		assert.deepEqual(examFocusNotesFor([], emptyMaterial(""), "teach"), []);
		assert.deepEqual(examFocusNotesFor([], emptyMaterial("   \n\t  "), "practice"), []);
	});

	// plan 025 part 1: register exam-focus wherever wire-only custom markers are listed
	it("treats exam-focus as wire-only neutral in nativeInputCause, failedResponseAtEnd, retryableReply, spanKeyOf, and projectView", () => {
		const notes = examFocusNotesFor([], emptyMaterial("Proofs"), "teach");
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
