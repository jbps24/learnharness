import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ChatRecord } from "../src/core/contracts/chat.ts";
import { EXAM_FOCUS_CAP } from "../src/core/contracts/course.ts";
import type { GraphNode } from "../src/core/contracts/graph.ts";
import { inheritCourseMaterial } from "../src/core/course-practice.ts";
import { newMessageId, newUserMessage, type LhMessage } from "../src/core/native-messages.ts";

function teachAssistant(nodeId: string, id = newMessageId()): LhMessage {
	return {
		id,
		role: "assistant",
		content: [{ type: "text", text: `<!-- teach:${nodeId} -->\nTeaching ${nodeId}` }],
		stopReason: "stop",
		timestamp: 20,
	} as never;
}

function makeLesson(id: string, title: string, examFocus?: string): { lesson: ChatRecord; msgId: string } {
	const msg = teachAssistant("n1");
	const lesson: ChatRecord = {
		id,
		title,
		createdAt: "2026-11-27T00:00:00.000Z",
		updatedAt: "2026-11-27T00:00:00.000Z",
		messages: [newUserMessage("start"), msg],
		tree: {
			nodes: [{ id: "n1", title: "Node 1" }],
			edges: [],
			version: 1,
		},
		courseMaterial: {
			files: [],
			methods: [],
			conflicts: [],
			...(examFocus !== undefined ? { examFocus } : {}),
		},
	};
	return { lesson, msgId: msg.id };
}

function makePick(id: string, provenance: Array<{ chatId: string; messageId: string }>): GraphNode {
	return {
		id,
		name: `Prop ${id}`,
		statement: `Statement ${id}`,
		aliases: [],
		createdAt: "2026-11-27T00:00:00.000Z",
		provenance,
	};
}

describe("inheritCourseMaterial examFocus", () => {
	// plan 025 part 1: none inherited when no source lesson has a non-empty focus
	it("returns undefined examFocus when no source lesson has a focus", () => {
		const a = makeLesson("c1", "Linear Algebra");
		const b = makeLesson("c2", "Analysis", "   ");
		const lessons = new Map<string, ChatRecord>([
			[a.lesson.id, a.lesson],
			[b.lesson.id, b.lesson],
		]);
		const picks = [makePick("p1", [{ chatId: "c1", messageId: a.msgId }, { chatId: "c2", messageId: b.msgId }])];
		const inherited = inheritCourseMaterial(picks, lessons);
		assert.equal(inherited.examFocus, undefined);
	});

	// plan 025 part 1: one lesson carries its trimmed focus
	it("carries trimmed examFocus from a single source lesson", () => {
		const a = makeLesson("c1", "Linear Algebra", "  Proofs by induction  ");
		const b = makeLesson("c2", "Analysis");
		const lessons = new Map<string, ChatRecord>([
			[a.lesson.id, a.lesson],
			[b.lesson.id, b.lesson],
		]);
		const picks = [
			makePick("p1", [{ chatId: "c1", messageId: a.msgId }]),
			makePick("p2", [{ chatId: "c1", messageId: a.msgId }, { chatId: "c2", messageId: b.msgId }]),
		];
		const inherited = inheritCourseMaterial(picks, lessons);
		assert.equal(inherited.examFocus, "Proofs by induction");
	});

	// plan 025 part 1: several source lessons with a focus -> one line each {lesson title}: {text}, joined by newlines
	it("joins focuses from two source lessons with their titles and newlines", () => {
		const a = makeLesson("c1", "Linear Algebra", "Eigenvalues");
		const b = makeLesson("c2", "Analysis", "Taylor series");
		const lessons = new Map<string, ChatRecord>([
			[a.lesson.id, a.lesson],
			[b.lesson.id, b.lesson],
		]);
		const picks = [
			makePick("p1", [{ chatId: "c1", messageId: a.msgId }]),
			makePick("p2", [{ chatId: "c2", messageId: b.msgId }]),
		];
		const inherited = inheritCourseMaterial(picks, lessons);
		assert.equal(inherited.examFocus, "Linear Algebra: Eigenvalues\nAnalysis: Taylor series");
	});

	// plan 025 part 1: joined focus is clipped to EXAM_FOCUS_CAP (1_500)
	it("clips joined examFocus to EXAM_FOCUS_CAP", () => {
		const a = makeLesson("c1", "Course A", "A".repeat(900));
		const b = makeLesson("c2", "Course B", "B".repeat(900));
		const lessons = new Map<string, ChatRecord>([
			[a.lesson.id, a.lesson],
			[b.lesson.id, b.lesson],
		]);
		const picks = [
			makePick("p1", [{ chatId: "c1", messageId: a.msgId }]),
			makePick("p2", [{ chatId: "c2", messageId: b.msgId }]),
		];
		const inherited = inheritCourseMaterial(picks, lessons);
		assert.ok(inherited.examFocus !== undefined);
		assert.equal(inherited.examFocus.length, EXAM_FOCUS_CAP);
		assert.ok(inherited.examFocus.startsWith("Course A: "));
	});
});
