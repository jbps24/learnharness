import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { EXAM_FOCUS_CAP, type CourseMaterial } from "../src/core/contracts/course.ts";
import type { ServerEvent } from "../src/core/events.ts";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-exam-focus-route-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { chatStore } = await import("../src/store/chats.ts");
const { subscribe } = await import("../src/core/events.ts");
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
		body: typeof body === "string" ? body : JSON.stringify(body),
	});
}

describe("exam focus course route", () => {
	// plan 025 part 2: PATCH { examFocus } trims, creates an empty courseMaterial when absent, stores it, and emits course-material-changed
	it("PATCH { examFocus } trims, creates empty courseMaterial when absent, and emits course-material-changed", async () => {
		const chat = chatStore.createChat("exam focus absent material");
		const events: ServerEvent[] = [];
		const off = subscribe((e) => {
			if (e.type === "course-material-changed" && e.chatId === chat.id) events.push(e);
		});
		try {
			const res = await courseRoute.PATCH(
				patchRequest(chat.id, { examFocus: "  proofs by induction  \n" }),
				routeCtx(chat.id),
			);
			assert.equal(res.status, 200);
			assert.deepEqual(events, [{ type: "course-material-changed", chatId: chat.id }]);

			const getRes = await courseRoute.GET(new Request(`http://localhost/api/chats/${chat.id}/course`), routeCtx(chat.id));
			assert.equal(getRes.status, 200);
			const body = (await getRes.json()) as { material: CourseMaterial | null };
			assert.deepEqual(body.material?.files, []);
			assert.deepEqual(body.material?.methods, []);
			assert.deepEqual(body.material?.conflicts, []);
			assert.equal(body.material?.examFocus, "proofs by induction");
		} finally {
			off();
		}
	});

	// plan 025 part 2: PATCH { examFocus } updates examFocus on existing courseMaterial without dropping files
	it("PATCH { examFocus } preserves existing courseMaterial fields", async () => {
		const chat = chatStore.createChat("exam focus existing material");
		chatStore.setCourseMaterial(chat.id, {
			files: [
				{
					path: "/course/notes.pdf",
					addedAt: "2026-11-27T10:00:00.000Z",
					via: "learner",
					binding: true,
					status: "assigned",
				},
			],
			methods: [],
			conflicts: [],
		});

		const res = await courseRoute.PATCH(
			patchRequest(chat.id, { examFocus: "computational problems" }),
			routeCtx(chat.id),
		);
		assert.equal(res.status, 200);
		const material = chatStore.getCourseMaterial(chat.id);
		assert.equal(material?.files.length, 1);
		assert.equal(material?.files[0]?.path, "/course/notes.pdf");
		assert.equal(material?.examFocus, "computational problems");
	});

	// plan 025 part 2: clearing the focus removes the key instead of storing an empty string
	it("PATCH { examFocus } with empty input removes the examFocus key", async () => {
		const chat = chatStore.createChat("exam focus key removal");
		chatStore.setCourseMaterial(chat.id, { files: [], methods: [], conflicts: [], examFocus: "old focus" });
		const res = await courseRoute.PATCH(patchRequest(chat.id, { examFocus: "" }), routeCtx(chat.id));
		assert.equal(res.status, 200);
		const material = chatStore.getCourseMaterial(chat.id);
		assert.equal(material?.examFocus, undefined);
		assert.equal(material !== null && "examFocus" in material, false);
	});

	// plan 025 part 2: PATCH { examFocus } with whitespace-only string trims to empty and emits course-material-changed
	it("PATCH { examFocus } clears examFocus on whitespace-only input", async () => {
		const chat = chatStore.createChat("exam focus clear");
		chatStore.setCourseMaterial(chat.id, {
			files: [],
			methods: [],
			conflicts: [],
			examFocus: "old focus",
		});

		const events: ServerEvent[] = [];
		const off = subscribe((e) => {
			if (e.type === "course-material-changed" && e.chatId === chat.id) events.push(e);
		});
		try {
			const res = await courseRoute.PATCH(patchRequest(chat.id, { examFocus: "   \n\t  " }), routeCtx(chat.id));
			assert.equal(res.status, 200);
			assert.deepEqual(events, [{ type: "course-material-changed", chatId: chat.id }]);
			const material = chatStore.getCourseMaterial(chat.id);
			assert.equal(material?.examFocus ?? "", "");
		} finally {
			off();
		}
	});

	// plan 025 part 2: over the 1,500-character cap PATCH answers 400 with "Keep it under 1,500 characters."
	it("PATCH { examFocus } accepts 1,500 trimmed chars and rejects 1,501 chars with 400", async () => {
		const chat = chatStore.createChat("exam focus cap");
		const atCap = "a".repeat(EXAM_FOCUS_CAP);
		const okRes = await courseRoute.PATCH(
			patchRequest(chat.id, { examFocus: `  ${atCap}  ` }),
			routeCtx(chat.id),
		);
		assert.equal(okRes.status, 200);
		assert.equal(chatStore.getCourseMaterial(chat.id)?.examFocus, atCap);

		const events: ServerEvent[] = [];
		const off = subscribe((e) => {
			if (e.type === "course-material-changed" && e.chatId === chat.id) events.push(e);
		});
		try {
			const overCap = "b".repeat(EXAM_FOCUS_CAP + 1);
			const badRes = await courseRoute.PATCH(
				patchRequest(chat.id, { examFocus: overCap }),
				routeCtx(chat.id),
			);
			assert.equal(badRes.status, 400);
			assert.deepEqual(await badRes.json(), { error: "Keep it under 1,500 characters." });
			assert.deepEqual(events, []);
			assert.equal(chatStore.getCourseMaterial(chat.id)?.examFocus, atCap);
		} finally {
			off();
		}
	});

	// plan 025 part 2: { examFocus: string } has no path and rejects malformed or mixed bodies
	it("PATCH returns 400 for non-string examFocus or mixed body shapes", async () => {
		const chat = chatStore.createChat("exam focus malformed");
		chatStore.setCourseMaterial(chat.id, {
			files: [
				{
					path: "/course/a.pdf",
					addedAt: "2026-11-27T10:00:00.000Z",
					via: "learner",
					binding: true,
					status: "pending",
				},
			],
			methods: [],
			conflicts: [],
		});

		for (const badBody of [
			{ examFocus: 123 },
			{ examFocus: null },
			{ path: "/course/a.pdf", examFocus: "focus" },
			{ examFocus: "focus", binding: false },
		]) {
			const res = await courseRoute.PATCH(patchRequest(chat.id, badBody), routeCtx(chat.id));
			assert.equal(res.status, 400, JSON.stringify(badBody));
		}
	});

	// plan 025 part 2: PATCH { examFocus } returns 404 when the chat is unknown
	it("PATCH { examFocus } returns 404 for unknown chat", async () => {
		const res = await courseRoute.PATCH(
			patchRequest("chat_missing", { examFocus: "focus" }),
			routeCtx("chat_missing"),
		);
		assert.equal(res.status, 404);
	});

	// plan 025 part 2: the other body shapes remain unchanged and preserve examFocus
	it("PATCH { path, binding } remains unchanged and preserves examFocus", async () => {
		const chat = chatStore.createChat("exam focus other shapes");
		chatStore.setCourseMaterial(chat.id, {
			files: [
				{
					path: "/course/a.pdf",
					addedAt: "2026-11-27T10:00:00.000Z",
					via: "learner",
					binding: true,
					status: "assigned",
				},
			],
			methods: [],
			conflicts: [],
			examFocus: "short derivations",
		});

		const res = await courseRoute.PATCH(
			patchRequest(chat.id, { path: "/course/a.pdf", binding: false }),
			routeCtx(chat.id),
		);
		assert.equal(res.status, 200);
		const material = chatStore.getCourseMaterial(chat.id);
		assert.equal(material?.files[0]?.binding, false);
		assert.equal(material?.examFocus, "short derivations");
	});
});
