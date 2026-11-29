import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { newBreakTakenMessage, type LhMessage } from "../src/core/native-messages.ts";
import {
	assistantText,
	cleanup,
	flush,
	mountLesson,
	turnFor,
	userMessage,
} from "./helpers/reading-position.tsx";

const near = (actual: number, expected: number, slack = 5) => Math.abs(actual - expected) <= slack;

const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

function takenBreak(now: number): LhMessage[] {
	return [
		userMessage("u1", "Teach me", now - 10),
		assistantText("a1", "Here is the first part.", now - 9),
		{
			id: "m_break",
			role: "assistant",
			api: "anthropic-messages",
			provider: "anthropic",
			model: "claude-sonnet-4-20250514",
			usage,
			stopReason: "toolUse",
			timestamp: now,
			content: [{ type: "toolCall", id: "tc_break", name: "suggest_break", arguments: { requestedBy: "window" } }],
		} as LhMessage,
		{
			id: "m_res",
			role: "toolResult",
			toolCallId: "tc_break",
			toolName: "suggest_break",
			content: [{ type: "text", text: "ok" }],
			details: { ok: true },
			isError: false,
			timestamp: now + 1,
		} as LhMessage,
		newBreakTakenMessage("tc_break", 5, now + 2),
	];
}

describe("reading position after Continue lesson (plan 029 part 2)", () => {
	afterEach(cleanup);

	// plan 029 part 2: when the break screen closes after Continue lesson (the continue post succeeded), the view lands on the return turn's start once the record carrying it is in
	it("lands on the first line of the return turn's answer after Continue", async () => {
		const now = Date.now();
		const messages = takenBreak(now);
		const lesson = mountLesson({
			messages,
			server: { messages, turns: [] },
			place: (layout) => {
				layout.place("u1", 0, 200);
				layout.place("a1", 200, 800);
				layout.place("r1", 1000, 1500);
			},
		});
		lesson.server.onBreakPost = (body) => {
			assert.equal(body.input.type, "continue");
			lesson.server.messages = [
				...messages,
				{ id: "m_end", role: "custom", customType: "break-ended", content: "", display: true, details: { toolCallId: "tc_break", breakMs: 300_000 }, timestamp: now + 3 } as LhMessage,
				assistantText("r1", "Welcome back. Here is the next part.", now + 4),
			];
			lesson.server.turns = [turnFor("r1")];
		};
		await lesson.layout.grew(100);
		await flush(100);

		const button = document.body.querySelector('[data-testid="break-screen"] button') as HTMLElement | null;
		assert.ok(button, "precondition: the break screen offers Continue lesson");
		const { act } = await import("react");
		act(() => { button.click(); });
		await lesson.layout.grew(100);
		await flush(600);

		assert.equal(document.body.querySelector('[data-testid="break-screen"]'), null, "precondition: the break screen closed");
		assert.ok(document.body.querySelector("#message-r1"), "precondition: the return turn's answer is drawn");
		assert.ok(near(lesson.layout.scrollTop(), 1000 - 16), `scrollTop ${lesson.layout.scrollTop()} should put the return answer 16 px below the top (bottom is ${lesson.layout.bottom()})`);
	});
});
