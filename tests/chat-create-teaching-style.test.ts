import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";

let tmpDir: string;
let POST: typeof import("../app/api/chats/route.ts").POST;
let stores: typeof import("../src/server/index.ts").stores;

before(async () => {
	tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-chat-create-style-"));
	process.env.LH_DATA_DIR = tmpDir;
	({ POST } = await import("../app/api/chats/route.ts"));
	({ stores } = await import("../src/server/index.ts"));
});

after(() => {
	fs.rmSync(tmpDir, { recursive: true, force: true });
});

function postCreate(body: unknown): Promise<Response> {
	return POST(
		new Request("http://test/api/chats", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		}),
	);
}

describe("session creation teachingStyle", () => {
	// plan 024 part 4: POST /api/chats accepts teachingStyle: "overview-first" for teach sessions
	it("stores teachingStyle overview-first for a teach session created via POST /api/chats", async () => {
		const res = await postCreate({ title: "Overview lesson", teachingStyle: "overview-first" });
		assert.equal(res.status, 200);
		const { id } = (await res.json()) as { id: string };
		const saved = stores.chatStore.getChat(id)!;
		assert.equal(saved.teachingStyle, "overview-first");
	});

	// plan 024 part 4: absent or non-overview-first teachingStyle is not stored
	it("omits teachingStyle when not provided or not overview-first", async () => {
		const res1 = await postCreate({ title: "Full depth lesson" });
		assert.equal(res1.status, 200);
		const { id: id1 } = (await res1.json()) as { id: string };
		assert.equal(stores.chatStore.getChat(id1)!.teachingStyle, undefined);
	});

	// plan 024 part 4: src/store/chats.ts createChat stores teachingStyle
	it("stores teachingStyle overview-first in createChat and omits it by default", () => {
		const overview = stores.chatStore.createChat("Direct overview", undefined, "overview-first");
		assert.equal(overview.teachingStyle, "overview-first");
		assert.equal(stores.chatStore.getChat(overview.id)!.teachingStyle, "overview-first");

		const plain = stores.chatStore.createChat("Direct default");
		assert.equal(plain.teachingStyle, undefined);
		assert.equal(stores.chatStore.getChat(plain.id)!.teachingStyle, undefined);
	});

	// plan 024 part 4: an overview-first session stays a teach session (not practice)
	it("does not tag an overview-first session as practice", () => {
		const overview = stores.chatStore.createChat("Overview kind", undefined, "overview-first");
		assert.equal(overview.kind, undefined);
		assert.equal(stores.chatStore.getChat(overview.id)!.kind, undefined);
	});
});
