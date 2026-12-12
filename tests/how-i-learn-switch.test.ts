import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import type { ChatRecord } from "../src/core/contracts/chat.ts";
import type { GraphNode } from "../src/core/contracts/graph.ts";
import type { ServerEvent } from "../src/core/events.ts";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-how-i-learn-switch-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { chatStore } = await import("../src/store/chats.ts");
const { inheritCourseMaterial, subscribe } = await import("../src/core/index.ts");
const courseRoute = await import("../app/api/chats/[id]/course/route.ts");

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

function routeCtx(id: string): { params: Promise<{ id: string }> } {
	return { params: Promise.resolve({ id }) };
}

function patchRequest(id: string, body: unknown): Request {
	return new Request(`http://localhost/api/chats/${id}/course`, {
		method: "PATCH",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
}

describe("how-i-learn per-chat switch", () => {
	// plan 059 part 1: PATCH { howILearn: false } on a chat without courseMaterial creates { files: [], methods: [], conflicts: [], howILearnOff: true } and emits course-material-changed
	it("PATCH { howILearn: false } initializes courseMaterial when absent and emits course-material-changed", async () => {
		const chat = chatStore.createChat("no material yet");
		const events: ServerEvent[] = [];
		const off = subscribe((e) => {
			if (e.type === "course-material-changed" && e.chatId === chat.id) events.push(e);
		});
		try {
			const res = await courseRoute.PATCH(patchRequest(chat.id, { howILearn: false }), routeCtx(chat.id));
			assert.equal(res.status, 200);
			assert.deepEqual(events, [{ type: "course-material-changed", chatId: chat.id }]);
			assert.deepEqual(chatStore.getCourseMaterial(chat.id), {
				files: [],
				methods: [],
				conflicts: [],
				howILearnOff: true,
			});
		} finally {
			off();
		}
	});

	// plan 059 part 1: PATCH { howILearn: true } removes howILearnOff, preserves other fields, and emits course-material-changed
	it("PATCH { howILearn: true } removes howILearnOff while preserving existing courseMaterial fields", async () => {
		const chat = chatStore.createChat("toggle on");
		chatStore.setCourseMaterial(chat.id, {
			files: [],
			methods: [],
			conflicts: [],
			examFocus: "Proofs only",
			howILearnOff: true,
		});

		const events: ServerEvent[] = [];
		const off = subscribe((e) => {
			if (e.type === "course-material-changed" && e.chatId === chat.id) events.push(e);
		});
		try {
			const res = await courseRoute.PATCH(patchRequest(chat.id, { howILearn: true }), routeCtx(chat.id));
			assert.equal(res.status, 200);
			assert.deepEqual(events, [{ type: "course-material-changed", chatId: chat.id }]);
			const material = chatStore.getCourseMaterial(chat.id);
			assert.deepEqual(material, {
				files: [],
				methods: [],
				conflicts: [],
				examFocus: "Proofs only",
			});
			assert.equal("howILearnOff" in (material ?? {}), false);
		} finally {
			off();
		}
	});

	// plan 059 part 1: PATCH { howILearn } returns 404 for unknown chat and 400 when malformed or combined with other keys
	it("PATCH returns 404 for unknown chat and 400 for non-boolean or combined keys", async () => {
		const missing = await courseRoute.PATCH(patchRequest("chat_missing", { howILearn: false }), routeCtx("chat_missing"));
		assert.equal(missing.status, 404);

		const chat = chatStore.createChat("bad patch");
		for (const bad of [{ howILearn: "false" }, { howILearn: false, examFocus: "Focus" }]) {
			const res = await courseRoute.PATCH(patchRequest(chat.id, bad), routeCtx(chat.id));
			assert.equal(res.status, 400, JSON.stringify(bad));
		}
	});

	// plan 059 part 1: inheritCourseMaterial sets howILearnOff: true iff any source lesson has howILearnOff: true
	it("inheritCourseMaterial sets howILearnOff: true when any source lesson has it off and omits it otherwise", () => {
		const lessonOn: ChatRecord = {
			id: "lesson_on",
			title: "Lesson On",
			createdAt: "2026-12-12T00:00:00.000Z",
			updatedAt: "2026-12-12T00:00:00.000Z",
			messages: [],
			tree: { nodes: [{ id: "n1", title: "Node 1" }], edges: [], version: 1 },
			courseMaterial: { files: [], methods: [], conflicts: [] },
		};
		const lessonOff: ChatRecord = {
			id: "lesson_off",
			title: "Lesson Off",
			createdAt: "2026-12-12T00:00:00.000Z",
			updatedAt: "2026-12-12T00:00:00.000Z",
			messages: [],
			tree: { nodes: [{ id: "n2", title: "Node 2" }], edges: [], version: 1 },
			courseMaterial: { files: [], methods: [], conflicts: [], howILearnOff: true },
		};
		const pickOn: GraphNode = {
			id: "g1",
			name: "Prop 1",
			statement: "Prop 1",
			aliases: [],
			createdAt: "2026-12-12T00:00:00.000Z",
			provenance: [{ chatId: "lesson_on", messageId: "m1" }],
		};
		const pickOff: GraphNode = {
			id: "g2",
			name: "Prop 2",
			statement: "Prop 2",
			aliases: [],
			createdAt: "2026-12-12T00:00:00.000Z",
			provenance: [{ chatId: "lesson_off", messageId: "m2" }],
		};
		const lessons = new Map<string, ChatRecord>([
			[lessonOn.id, lessonOn],
			[lessonOff.id, lessonOff],
		]);

		const allOn = inheritCourseMaterial([pickOn], lessons);
		assert.equal("howILearnOff" in allOn, false);

		const mixed = inheritCourseMaterial([pickOn, pickOff], lessons);
		assert.equal(mixed.howILearnOff, true);
	});

	// plan 059 part 1: practice creation via POST /api/chats persists howILearnOff even without files, propositionMethods, or examFocus
	it("POST /api/chats persists howILearnOff for practice sessions when only howILearnOff is set on the source lesson", async () => {
		const { stores } = await import("../src/server/index.ts");
		const chatsRoute = await import("../app/api/chats/route.ts");

		const lesson = chatStore.createChat("Source lesson");
		chatStore.saveTree(lesson.id, { nodes: [{ id: "n1", title: "Node 1" }], edges: [], version: 1 });
		chatStore.setCourseMaterial(lesson.id, {
			files: [],
			methods: [],
			conflicts: [],
			howILearnOff: true,
		});

		const prop = {
			id: "g_practice_switch",
			name: "Prop Practice",
			statement: "A proposition from the source lesson.",
		};
		stores.graphStore.appendNode({
			id: prop.id,
			name: prop.name,
			statement: prop.statement,
			aliases: [],
			createdAt: "2026-12-12T00:00:00.000Z",
			provenance: [{ chatId: lesson.id, messageId: "m1" }],
		});

		const res = await chatsRoute.POST(
			new Request("http://localhost/api/chats", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					kind: "practice",
					graphContext: { propositions: [prop] },
				}),
			}),
		);
		assert.equal(res.status, 200);
		const body = (await res.json()) as { id: string };
		assert.equal(chatStore.getCourseMaterial(body.id)?.howILearnOff, true);
	});
});
