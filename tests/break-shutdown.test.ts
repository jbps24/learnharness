import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import { breakState, breakTimings } from "../src/core/breaks.ts";
import { subscribe } from "../src/core/events.ts";
import {
	newBreakEndedMessage,
	newBreakSkippedMessage,
	newBreakTakenMessage,
	newUserMessage,
	type LhMarkerMessage,
	type LhMessage,
} from "../src/core/native-messages.ts";

const MIN = 60_000;
const TIMINGS = breakTimings({ intervalMinutes: 45, lengthMinutes: 10, resetMinutes: 10 });
const QUIT_NOTE =
	"[Session note] The learner closed the app during a break and is back now. Re-orient them in one line (where we are, what's next), then continue teaching.";

let tmpDir: string;
let stores: typeof import("../src/server/index.ts").stores;
let endRunningBreaks: typeof import("../src/server/break-shutdown.ts").endRunningBreaks;

before(async () => {
	tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-break-shutdown-"));
	process.env.LH_DATA_DIR = tmpDir;
	({ stores } = await import("../src/server/index.ts"));
	({ endRunningBreaks } = await import("../src/server/break-shutdown.ts"));
});

after(() => {
	fs.rmSync(tmpDir, { recursive: true, force: true });
});

function offerMessages(callId: string, baseTime: number): LhMessage[] {
	return [
		{ ...newUserMessage("hi"), id: `u_${callId}`, timestamp: baseTime - 5 * MIN },
		{
			id: `a_${callId}`,
			role: "assistant",
			content: [{ type: "toolCall", id: callId, name: "suggest_break", arguments: { requestedBy: "window" } }],
			stopReason: "toolUse",
			timestamp: baseTime - 1000,
		} as never,
		{
			id: `r_${callId}`,
			role: "toolResult",
			toolCallId: callId,
			toolName: "suggest_break",
			content: [{ type: "text", text: "ok" }],
			details: { ok: true },
			isError: false,
			timestamp: baseTime - 500,
		} as never,
	];
}

function assistantReply(id: string, text: string, timestamp: number): LhMessage {
	return {
		id,
		role: "assistant",
		content: [{ type: "text", text }],
		stopReason: "stop",
		timestamp,
	} as never;
}

describe("endRunningBreaks", () => {
	// plan 027 part 2: taken break with no teacher reply appends break-ended with breakMs = now - takenAt, quit note, and emits record-changed
	it("ends a taken break with breakMs and the quit note when no teacher reply followed", () => {
		const takenAt = 1_700_000_000_000;
		const now = takenAt + 4 * MIN;
		const chat = stores.chatStore.createChat("Taken no reply");
		const events: string[] = [];
		const off = subscribe((e) => {
			if (e.type === "record-changed") events.push(e.chatId);
		});
		try {
			stores.chatStore.saveMessages(chat.id, [
				...offerMessages("call_1", takenAt),
				newBreakTakenMessage("call_1", 10, takenAt),
			]);

			endRunningBreaks(now);

			const saved = stores.chatStore.getChat(chat.id)!;
			const ended = saved.messages.filter(
				(m): m is LhMarkerMessage => m.role === "custom" && m.customType === "break-ended",
			);
			assert.equal(ended.length, 1);
			assert.equal(ended[0]!.content, QUIT_NOTE);
			assert.deepEqual(ended[0]!.details, { toolCallId: "call_1", breakMs: 4 * MIN });
			assert.equal(ended[0]!.timestamp, now);
			assert.deepEqual(events, [chat.id]);

			const state = breakState(saved.messages, saved.sideChats, TIMINGS, true, now);
			assert.equal(state.latest?.outcome, "ended");
			assert.equal(state.latest?.breakMs, 4 * MIN);
		} finally {
			off();
			stores.chatStore.deleteChat(chat.id);
		}
	});

	// plan 027 part 2: break-ended content is "" when a teacher reply was written after the break-taken marker
	it("ends a taken break with empty content when a teacher reply was written after break-taken", () => {
		const takenAt = 1_700_000_000_000;
		const now = takenAt + 7 * MIN;
		const chat = stores.chatStore.createChat("Taken with reply");
		const events: string[] = [];
		const off = subscribe((e) => {
			if (e.type === "record-changed") events.push(e.chatId);
		});
		try {
			stores.chatStore.saveMessages(chat.id, [
				...offerMessages("call_2", takenAt),
				newBreakTakenMessage("call_2", 10, takenAt),
				assistantReply("a_return", "Welcome back! Let's pick up where we left off.", takenAt + 5000),
			]);

			endRunningBreaks(now);

			const saved = stores.chatStore.getChat(chat.id)!;
			const ended = saved.messages.filter(
				(m): m is LhMarkerMessage => m.role === "custom" && m.customType === "break-ended",
			);
			assert.equal(ended.length, 1);
			assert.equal(ended[0]!.content, "");
			assert.deepEqual(ended[0]!.details, { toolCallId: "call_2", breakMs: 7 * MIN });
			assert.deepEqual(events, [chat.id]);
		} finally {
			off();
			stores.chatStore.deleteChat(chat.id);
		}
	});

	// plan 027 part 2: only the latest break is checked; an earlier ended break and earlier replies do not suppress the quit note
	it("ends only the latest taken break when an earlier break already ended", () => {
		const firstTakenAt = 1_700_000_000_000;
		const secondTakenAt = firstTakenAt + 50 * MIN;
		const now = secondTakenAt + 3 * MIN;
		const chat = stores.chatStore.createChat("Two breaks");
		try {
			stores.chatStore.saveMessages(chat.id, [
				...offerMessages("call_old", firstTakenAt),
				newBreakTakenMessage("call_old", 10, firstTakenAt),
				assistantReply("a_old_reply", "Back from first break.", firstTakenAt + 2000),
				newBreakEndedMessage("call_old", 5 * MIN, "", firstTakenAt + 5 * MIN),
				...offerMessages("call_new", secondTakenAt),
				newBreakTakenMessage("call_new", 10, secondTakenAt),
			]);

			endRunningBreaks(now);

			const saved = stores.chatStore.getChat(chat.id)!;
			const ended = saved.messages.filter(
				(m): m is LhMarkerMessage => m.role === "custom" && m.customType === "break-ended",
			);
			assert.equal(ended.length, 2);
			assert.deepEqual(ended[1]!.details, { toolCallId: "call_new", breakMs: 3 * MIN });
			assert.equal(ended[1]!.content, QUIT_NOTE);
		} finally {
			stores.chatStore.deleteChat(chat.id);
		}
	});

	// plan 027 part 2: skipped, ended, pending, and no-break teaching chats are untouched
	it("leaves skipped, ended, pending, and no-break teaching chats untouched", () => {
		const base = 1_700_000_000_000;
		const now = base + 5 * MIN;
		const skippedChat = stores.chatStore.createChat("Skipped");
		const endedChat = stores.chatStore.createChat("Ended");
		const pendingChat = stores.chatStore.createChat("Pending");
		const plainChat = stores.chatStore.createChat("No break");
		const events: string[] = [];
		const off = subscribe((e) => {
			if (e.type === "record-changed") events.push(e.chatId);
		});
		try {
			stores.chatStore.saveMessages(skippedChat.id, [
				...offerMessages("call_skip", base),
				newBreakSkippedMessage("call_skip", base),
			]);
			stores.chatStore.saveMessages(endedChat.id, [
				...offerMessages("call_end", base),
				newBreakTakenMessage("call_end", 10, base),
				newBreakEndedMessage("call_end", 2 * MIN, "", base + 2 * MIN),
			]);
			stores.chatStore.saveMessages(pendingChat.id, offerMessages("call_pend", base));
			stores.chatStore.saveMessages(plainChat.id, [
				{ ...newUserMessage("hello"), id: "u_plain", timestamp: base },
			]);

			const beforeCounts = new Map(
				[skippedChat, endedChat, pendingChat, plainChat].map((c) => [
					c.id,
					stores.chatStore.getChat(c.id)!.messages.length,
				]),
			);

			endRunningBreaks(now);

			for (const c of [skippedChat, endedChat, pendingChat, plainChat]) {
				assert.equal(stores.chatStore.getChat(c.id)!.messages.length, beforeCounts.get(c.id));
			}
			assert.deepEqual(events, []);
		} finally {
			off();
			for (const c of [skippedChat, endedChat, pendingChat, plainChat]) {
				stores.chatStore.deleteChat(c.id);
			}
		}
	});

	// plan 027 part 2: practice chats are untouched
	it("leaves practice chats with a taken break untouched", () => {
		const takenAt = 1_700_000_000_000;
		const now = takenAt + 5 * MIN;
		const practice = stores.chatStore.createChat("Practice session", "practice");
		const events: string[] = [];
		const off = subscribe((e) => {
			if (e.type === "record-changed") events.push(e.chatId);
		});
		try {
			stores.chatStore.saveMessages(practice.id, [
				...offerMessages("call_prac", takenAt),
				newBreakTakenMessage("call_prac", 10, takenAt),
			]);

			endRunningBreaks(now);

			const saved = stores.chatStore.getChat(practice.id)!;
			const ended = saved.messages.filter((m) => m.role === "custom" && m.customType === "break-ended");
			assert.equal(ended.length, 0);
			assert.deepEqual(events, []);
		} finally {
			off();
			stores.chatStore.deleteChat(practice.id);
		}
	});

	// plan 027 part 2: synchronous writes through the chat store; one failing chat never stops the others
	it("continues ending remaining chats when one chat throws during write", () => {
		const takenAt = 1_700_000_000_000;
		const now = takenAt + 6 * MIN;
		const good1 = stores.chatStore.createChat("Good 1");
		const bad = stores.chatStore.createChat("Bad");
		const good2 = stores.chatStore.createChat("Good 2");
		const events: string[] = [];
		const off = subscribe((e) => {
			if (e.type === "record-changed") events.push(e.chatId);
		});
		const origSaveMessages = stores.chatStore.saveMessages;
		try {
			origSaveMessages(good1.id, [...offerMessages("call_g1", takenAt), newBreakTakenMessage("call_g1", 10, takenAt)]);
			origSaveMessages(bad.id, [...offerMessages("call_bad", takenAt), newBreakTakenMessage("call_bad", 10, takenAt)]);
			origSaveMessages(good2.id, [...offerMessages("call_g2", takenAt), newBreakTakenMessage("call_g2", 10, takenAt)]);

			stores.chatStore.saveMessages = (id, messages) => {
				if (id === bad.id) throw new Error("simulated write failure");
				return origSaveMessages(id, messages);
			};

			endRunningBreaks(now);

			for (const g of [good1, good2]) {
				const saved = stores.chatStore.getChat(g.id)!;
				const ended = saved.messages.filter((m) => m.role === "custom" && m.customType === "break-ended");
				assert.equal(ended.length, 1);
				assert.ok(events.includes(g.id));
			}
			const savedBad = stores.chatStore.getChat(bad.id)!;
			assert.equal(savedBad.messages.filter((m) => m.role === "custom" && m.customType === "break-ended").length, 0);
			assert.ok(!events.includes(bad.id));
		} finally {
			stores.chatStore.saveMessages = origSaveMessages;
			off();
			stores.chatStore.deleteChat(good1.id);
			stores.chatStore.deleteChat(bad.id);
			stores.chatStore.deleteChat(good2.id);
		}
	});

	// kills M1-21f5ff7f16: an aborted assistant message after break-taken does not count as a teacher reply
	it("includes the quit note when only an aborted assistant message followed break-taken", () => {
		const takenAt = 1_700_000_000_000;
		const now = takenAt + 4 * MIN;
		const chat = stores.chatStore.createChat("Taken with aborted reply");
		try {
			stores.chatStore.saveMessages(chat.id, [
				...offerMessages("call_aborted", takenAt),
				newBreakTakenMessage("call_aborted", 10, takenAt),
				{
					id: "a_aborted",
					role: "assistant",
					content: [{ type: "text", text: "Partial reply" }],
					stopReason: "aborted",
					timestamp: takenAt + 5000,
				} as never,
			]);

			endRunningBreaks(now);

			const saved = stores.chatStore.getChat(chat.id)!;
			const ended = saved.messages.filter(
				(m): m is LhMarkerMessage => m.role === "custom" && m.customType === "break-ended",
			);
			assert.equal(ended.length, 1);
			assert.equal(ended[0]!.content, QUIT_NOTE);
			assert.deepEqual(ended[0]!.details, { toolCallId: "call_aborted", breakMs: 4 * MIN });
		} finally {
			stores.chatStore.deleteChat(chat.id);
		}
	});
});
