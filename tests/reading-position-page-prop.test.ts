import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { ReactElement } from "react";
import ChatPage from "../app/chat/[id]/page.tsx";
import type { LhMessage, TurnUsage } from "../src/core/index.ts";
import { stores } from "../src/server/index.ts";

const userMsg = (id: string, text: string, timestamp: number): LhMessage =>
	({ id, role: "user", content: text, timestamp }) as LhMessage;

const assistantMsg = (id: string, text: string, timestamp: number): LhMessage =>
	({
		id,
		role: "assistant",
		content: [{ type: "text", text }],
		stopReason: "stop",
		timestamp,
		provider: "openrouter",
		model: "test",
	}) as LhMessage;

const turnFor = (messageId: string): TurnUsage => ({
	id: `turn_${messageId}`,
	messageId,
	at: "2026-11-28T00:00:00.000Z",
	model: "anthropic:claude-sonnet-4-5",
	steps: [],
});

describe("reading-position page prop (plan 030 part 1)", () => {
	const created: string[] = [];

	afterEach(() => {
		while (created.length > 0) {
			const id = created.pop()!;
			stores.chatStore.deleteChat(id);
		}
	});

	// plan 030 part 1: app/chat/[id]/page.tsx computes newestAnswerStartId(chat.messages, chat.turns ?? []) and passes it to Chat as initialAnswerStartId
	it("passes newestAnswerStartId of the record as initialAnswerStartId", async () => {
		const chat = stores.chatStore.createChat("Page prop test");
		created.push(chat.id);
		stores.chatStore.saveMessages(chat.id, [
			userMsg("u1", "First question", 1),
			assistantMsg("a1", "First answer", 2),
			userMsg("u2", "Second question", 3),
			assistantMsg("a2", "Second answer", 4),
		]);
		stores.chatStore.appendTurnUsage(chat.id, turnFor("a1"));
		stores.chatStore.appendTurnUsage(chat.id, turnFor("a2"));

		const element = (await ChatPage({
			params: Promise.resolve({ id: chat.id }),
			searchParams: Promise.resolve({}),
		})) as ReactElement<{ initialAnswerStartId?: string }>;

		assert.equal(element.props.initialAnswerStartId, "a2");
	});

	// plan 030 part 1: a record without turns passes undefined as initialAnswerStartId
	it("passes undefined as initialAnswerStartId when the record has no turns", async () => {
		const chat = stores.chatStore.createChat("No turns test");
		created.push(chat.id);
		stores.chatStore.saveMessages(chat.id, [
			userMsg("u1", "First question", 1),
			assistantMsg("a1", "First answer", 2),
		]);

		const element = (await ChatPage({
			params: Promise.resolve({ id: chat.id }),
			searchParams: Promise.resolve({}),
		})) as ReactElement<{ initialAnswerStartId?: string }>;

		assert.equal(element.props.initialAnswerStartId, undefined);
	});
});
