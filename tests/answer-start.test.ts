import assert from "node:assert/strict";
import { test } from "node:test";
import { newestAnswerStartId } from "../components/transcript-rows.ts";
import type { LhMarkerMessage, LhMessage, TurnUsage } from "../src/core/index.ts";

const assistant = (id: string): LhMessage =>
	({
		id,
		role: "assistant",
		content: [{ type: "text", text: "Answer." }],
		timestamp: 1,
	}) as LhMessage;

const user = (id: string): LhMessage =>
	({
		id,
		role: "user",
		content: "Question.",
		timestamp: 1,
	}) as LhMessage;

const custom = (id: string): LhMarkerMessage => ({
	id,
	role: "custom",
	customType: "plan-block",
	content: "",
	display: true,
	details: {},
	timestamp: 1,
});

const turn = (messageId: string, id = `turn_${messageId}`): TurnUsage => ({
	id,
	messageId,
	at: "2026-11-28T00:00:00.000Z",
	model: "anthropic:claude-sonnet-4-5",
	steps: [],
});

// plan 029 part 1: turns [a1, a2] with both in the record -> a2
test("returns newest assistant messageId when all turns exist in record", () => {
	const messages = [user("u1"), assistant("a1"), user("u2"), assistant("a2")];
	assert.equal(newestAnswerStartId(messages, [turn("a1"), turn("a2")]), "a2");
});

// plan 029 part 1: turns [a1, gone] -> a1
test("skips missing messageId and returns older assistant messageId", () => {
	const messages = [user("u1"), assistant("a1")];
	assert.equal(newestAnswerStartId(messages, [turn("a1"), turn("gone")]), "a1");
});

// plan 029 part 1: [] -> undefined; none found -> undefined
test("returns undefined for empty turns or when no turn matches an assistant message", () => {
	const messages = [user("u1"), assistant("a1")];
	assert.equal(newestAnswerStartId(messages, []), undefined);
	assert.equal(newestAnswerStartId([], [turn("a1")]), undefined);
	assert.equal(newestAnswerStartId([user("u1"), custom("c1")], [turn("u1"), turn("c1")]), undefined);
});

// plan 029 part 1: newest entry pointing at a custom message -> the next older valid one
test("skips turn pointing at a custom or non-assistant message and returns older valid assistant messageId", () => {
	const messages = [user("u1"), assistant("a1"), custom("c1")];
	assert.equal(newestAnswerStartId(messages, [turn("a1"), turn("c1")]), "a1");
});

// plan 029 part 1: an assistant message after the newest turn's message that has no turn entry does not change the result
test("ignores assistant message after newest turn when it has no turn entry", () => {
	const messages = [user("u1"), assistant("a1"), assistant("a2")];
	assert.equal(newestAnswerStartId(messages, [turn("a1")]), "a1");
});
