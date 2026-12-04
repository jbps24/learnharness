import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-chat-archive-route-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { chatStore } = await import("../src/store/chats.ts");
const { PUT } = await import("../app/api/chats/[id]/archive/route.ts");

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

function makePutRequest(id: string, body: string, contentType = "application/json"): Request {
	return new Request(`http://localhost/api/chats/${id}/archive`, {
		method: "PUT",
		headers: { "content-type": contentType },
		body,
	});
}

describe("PUT /api/chats/[id]/archive", () => {
	// plan 040 part 1: unknown chat returns 404 { error: "Not found" }
	it("returns 404 for an unknown chat", async () => {
		const res = await PUT(
			makePutRequest("chat_missing", JSON.stringify({ archived: true })),
			{ params: Promise.resolve({ id: "chat_missing" }) },
		);
		assert.equal(res.status, 404);
		assert.deepEqual(await res.json(), { error: "Not found" });
	});

	// plan 040 part 1: body {} returns 400 { error: "Expected { archived: boolean }" }
	it("returns 400 for empty object {}", async () => {
		const chat = chatStore.createChat("Route validation empty");
		const res = await PUT(
			makePutRequest(chat.id, JSON.stringify({})),
			{ params: Promise.resolve({ id: chat.id }) },
		);
		assert.equal(res.status, 400);
		assert.deepEqual(await res.json(), { error: "Expected { archived: boolean }" });
		chatStore.deleteChat(chat.id);
	});

	// plan 040 part 1: body { archived: "yes" } returns 400 { error: "Expected { archived: boolean }" }
	it("returns 400 when archived is not a boolean", async () => {
		const chat = chatStore.createChat("Route validation string");
		const res = await PUT(
			makePutRequest(chat.id, JSON.stringify({ archived: "yes" })),
			{ params: Promise.resolve({ id: chat.id }) },
		);
		assert.equal(res.status, 400);
		assert.deepEqual(await res.json(), { error: "Expected { archived: boolean }" });
		chatStore.deleteChat(chat.id);
	});

	// plan 040 part 1: non-JSON body returns 400 { error: "Expected { archived: boolean }" }
	it("returns 400 for non-JSON body", async () => {
		const chat = chatStore.createChat("Route validation non-json");
		const res = await PUT(
			makePutRequest(chat.id, "not json", "text/plain"),
			{ params: Promise.resolve({ id: chat.id }) },
		);
		assert.equal(res.status, 400);
		assert.deepEqual(await res.json(), { error: "Expected { archived: boolean }" });
		chatStore.deleteChat(chat.id);
	});

	// plan 040 part 1: { archived: true } returns 200 { archivedAt: <ISO string> } and { archived: false } returns 200 { archivedAt: null }
	it("returns 200 with archivedAt on archive and null on unarchive", async () => {
		const chat = chatStore.createChat("Route archive round-trip");

		const archiveRes = await PUT(
			makePutRequest(chat.id, JSON.stringify({ archived: true })),
			{ params: Promise.resolve({ id: chat.id }) },
		);
		assert.equal(archiveRes.status, 200);
		const archiveBody = (await archiveRes.json()) as { archivedAt: unknown };
		assert.equal(typeof archiveBody.archivedAt, "string");
		assert.ok(!Number.isNaN(Date.parse(archiveBody.archivedAt as string)));
		assert.equal(chatStore.getChat(chat.id)?.archivedAt, archiveBody.archivedAt);

		const unarchiveRes = await PUT(
			makePutRequest(chat.id, JSON.stringify({ archived: false })),
			{ params: Promise.resolve({ id: chat.id }) },
		);
		assert.equal(unarchiveRes.status, 200);
		assert.deepEqual(await unarchiveRes.json(), { archivedAt: null });
		assert.equal(chatStore.getChat(chat.id)?.archivedAt, undefined);

		chatStore.deleteChat(chat.id);
	});
});
