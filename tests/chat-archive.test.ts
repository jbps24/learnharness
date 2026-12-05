import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-chat-archive-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { chatStore } = await import("../src/store/chats.ts");
const { subscribe } = await import("../src/core/events.ts");

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

describe("chatStore.setArchived", () => {
	// plan 040 part 1: setArchived(id, true, at) sets archivedAt to the given time and keeps updatedAt unchanged
	it("sets archivedAt to the given time and keeps updatedAt", () => {
		const chat = chatStore.createChat("Archive fixture");
		const at = "2026-12-04T12:00:00.000Z";

		const updated = chatStore.setArchived(chat.id, true, at);
		assert.equal(updated.archivedAt, at);
		assert.equal(updated.updatedAt, chat.updatedAt);

		const reloaded = chatStore.getChat(chat.id);
		assert.equal(reloaded?.archivedAt, at);
		assert.equal(reloaded?.updatedAt, chat.updatedAt);

		chatStore.deleteChat(chat.id);
	});

	// plan 040 part 1: setArchived(id, false, at) removes archivedAt and keeps updatedAt unchanged
	it("removes archivedAt when archived is false and keeps updatedAt", () => {
		const chat = chatStore.createChat("Unarchive fixture");
		chatStore.setArchived(chat.id, true, "2026-12-04T12:00:00.000Z");

		const updated = chatStore.setArchived(chat.id, false, "2026-12-04T13:00:00.000Z");
		assert.equal(updated.archivedAt, undefined);
		assert.equal("archivedAt" in updated, false);
		assert.equal(updated.updatedAt, chat.updatedAt);

		const reloaded = chatStore.getChat(chat.id);
		assert.ok(reloaded);
		assert.equal("archivedAt" in reloaded, false);

		chatStore.deleteChat(chat.id);
	});

	// plan 040 part 1: archivedAt round-trips through listChats
	it("round-trips archivedAt through listChats", () => {
		const chat = chatStore.createChat("List round-trip fixture");
		const at = "2026-12-04T12:00:00.000Z";

		assert.equal(chatStore.listChats().find((c) => c.id === chat.id)?.archivedAt, undefined);

		chatStore.setArchived(chat.id, true, at);
		assert.equal(chatStore.listChats().find((c) => c.id === chat.id)?.archivedAt, at);

		chatStore.setArchived(chat.id, false, "2026-12-04T13:00:00.000Z");
		const afterUnarchive = chatStore.listChats().find((c) => c.id === chat.id);
		assert.ok(afterUnarchive);
		assert.equal(afterUnarchive.archivedAt, undefined);

		chatStore.deleteChat(chat.id);
	});

	// plan 040 part 1: a missing chat throws Chat not found: <id>
	it("throws when the chat is missing", () => {
		assert.throws(
			() => chatStore.setArchived("chat_missing", true, "2026-12-04T12:00:00.000Z"),
			/Chat not found: chat_missing/,
		);
		assert.throws(
			() => chatStore.setArchived("chat_missing", false, "2026-12-04T12:00:00.000Z"),
			/Chat not found: chat_missing/,
		);
	});

	// plan 040 part 1: one chats-changed event per call (pattern: tests/chat-store-events.test.ts)
	it("emits one chats-changed event per call", () => {
		const chat = chatStore.createChat("Archive events fixture");
		let announces = 0;
		const off = subscribe((e) => {
			if (e.type === "chats-changed") announces++;
		});

		chatStore.setArchived(chat.id, true, "2026-12-04T12:00:00.000Z");
		assert.equal(announces, 1, "archive announces post-write");

		chatStore.setArchived(chat.id, false, "2026-12-04T13:00:00.000Z");
		assert.equal(announces, 2, "unarchive announces post-write");

		off();
		chatStore.deleteChat(chat.id);
	});
});
