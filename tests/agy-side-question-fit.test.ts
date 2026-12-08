/**
 * Plan 054 part 1: side questions on Antigravity trim the oldest lesson
 * blocks to fit AGY_MAX_INPUT_BYTES (192,000 bytes) while preserving the
 * attached segment and every open question/problem.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

// ── the seam, BEFORE any config-loading import ─────────────────────────────
const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-agy-side-fit-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { chatStore } = await import("../src/store/chats.ts");
const { createSideChatService } = await import("../src/server/side-chat.ts");
const { ANTIGRAVITY_PROVIDER } = await import("../src/core/contracts/antigravity.ts");
const { AGY_MAX_INPUT_BYTES, antigravityRequestBytes } = await import("../src/agent/antigravity/request.ts");
const { sideAnswerMessages } = await import("../src/agent/side-chat.ts");
const { newCompactionMarker, newUserMessage, sideChatLessonDocument } = await import("../src/core/index.ts");

import { createFauxCore, fauxAssistantMessage, type AssistantMessage, type Message, type ToolCall } from "@earendil-works/pi-ai";
import type { LhMessage, QuestionAnswerData, SideChatAnchor, SideChatThread } from "../src/core/index.ts";
import type { PiEngine } from "../src/agent/models.ts";

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

// ── helpers ─────────────────────────────────────────────────────────────────

const OMISSION_NOTE = "### Earlier session history\n\nOlder lesson text is omitted because this request has a size limit.";

let seq = 0;
function assistant(content: AssistantMessage["content"], stopReason: AssistantMessage["stopReason"] = "stop"): LhMessage {
	const base = fauxAssistantMessage("x");
	return { ...base, content, stopReason, id: `msg_a${seq++}` } as LhMessage;
}
const text = (t: string) => ({ type: "text" as const, text: t });
const call = (id: string, name: string, args: Record<string, unknown>): ToolCall => ({ type: "toolCall", id, name, arguments: args as ToolCall["arguments"] });
function result(toolCallId: string, toolName: string, details: unknown, isError = false): LhMessage {
	return { role: "toolResult", toolCallId, toolName, content: [text("ok")], details, isError, timestamp: Date.now(), id: `msg_r${seq++}` } as LhMessage;
}

function answeredQuiz(questionText: string): QuestionAnswerData {
	return {
		kind: "quiz",
		tool: "quiz",
		questionText,
		options: [
			{ index: 1, label: "Yes" },
			{ index: 2, label: "No" },
		],
		dontKnow: false,
		answers: [{ index: 1, label: "Yes", value: "yes" }],
		correct: true,
		correctIndices: [1],
		explanation: "Because.",
		confidence: 90,
		answeredAt: new Date().toISOString(),
	};
}

interface Ndjson {
	type: string;
	text?: string;
	error?: string;
	thread?: SideChatThread;
}

async function readAll(res: Response): Promise<Ndjson[]> {
	const body = await res.text();
	return body
		.split("\n")
		.filter((l) => l.trim())
		.map((l) => JSON.parse(l) as Ndjson);
}

interface CapturedRequest {
	messages: Message[];
}

function setupHarness(opts: { provider?: string; contextWindow?: number; maxTokens?: number } = {}) {
	const faux = createFauxCore({});
	const baseModel = faux.getModel();
	const model: PiEngine["model"] = {
		...baseModel,
		provider: opts.provider ?? ANTIGRAVITY_PROVIDER,
		contextWindow: opts.contextWindow ?? 150_000,
		maxTokens: opts.maxTokens ?? 8_192,
	};
	const captured: CapturedRequest[] = [];
	const engine: PiEngine = {
		model,
		streamFn: (m, context, options) => {
			captured.push({ messages: context.messages });
			return faux.streamSimple(m, context, options);
		},
	};
	const service = createSideChatService({
		chatStore,
		engineFor: async () => engine,
		instructions: () => "SIDE-INSTRUCTIONS",
	});
	const queueAnswer = (reply = "Short helper answer.") => faux.appendResponses([() => fauxAssistantMessage(reply)]);
	return { service, engine, captured, queueAnswer };
}

/** The size the server measures: the user/assistant turns plus the instructions
 * (the captured context carries the instructions as a system message too). */
function requestBytes(req: CapturedRequest): number {
	return antigravityRequestBytes(
		req.messages.filter((m) => (m.role as string) !== "system"),
		"SIDE-INSTRUCTIONS",
	);
}

/** The text of the first user turn; the request context may hold it as parts. */
function firstUserText(messages: readonly Message[]): string {
	const first = messages.find((m) => m.role === "user");
	assert.ok(first && first.role === "user", "the request must hold a user turn");
	if (typeof first.content === "string") return first.content;
	return first.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

function extractLesson(messages: readonly Message[]): string {
	const match = /<lesson>\n([\s\S]*?)\n<\/lesson>/.exec(firstUserText(messages));
	assert.ok(match, "first user turn must wrap the lesson in <lesson>...</lesson>");
	return match[1]!;
}

function makeLargeLesson(turnCount: number, bytesPerTurn = 10_000, char = "a") {
	const messages: LhMessage[] = [];
	const anchors: { index: number; message: LhMessage; tag: string; learnerText: string; teacherText: string }[] = [];
	for (let i = 0; i < turnCount; i++) {
		const tag = `TURN_${String(i).padStart(3, "0")}`;
		const pad = char.repeat(Math.max(1, bytesPerTurn - tag.length - 1));
		const learnerText = `Learner LRN_${String(i).padStart(3, "0")} ${pad.slice(0, 200)}`;
		const teacherText = `${tag} ${pad}`;
		messages.push(newUserMessage(learnerText));
		const msg = assistant([text(teacherText)]);
		messages.push(msg);
		anchors.push({ index: i, message: msg, tag, learnerText, teacherText });
	}
	return { messages, anchors };
}

function bigLearner(tag: string, bytes = 10_000): LhMessage {
	return newUserMessage(`${tag} ${"b".repeat(bytes)}`);
}

function anchorFor(message: LhMessage, blockText: string): SideChatAnchor {
	return { messageId: message.id, partId: `${message.id}-t0`, blockIndex: 0, blockText };
}

// ── tests ───────────────────────────────────────────────────────────────────

describe("agy side question fit", () => {
	// plan 054 part 1: ~300 KB lesson on agy -> status 200, request <= AGY_MAX_INPUT_BYTES, holds newest segment, starts with omission note, lacks oldest text, nothing written to chat record
	it("trims a ~300 KB lesson on agy to at or under 192,000 bytes, keeping the newest segment and omitting the oldest text", async () => {
		const { service, captured, queueAnswer } = setupHarness();
		const { messages, anchors } = makeLargeLesson(30, 10_000);
		const chat = chatStore.createChat("agy-300kb");
		chatStore.saveMessages(chat.id, messages);
		const beforeMessages = chatStore.getChat(chat.id)!.messages;

		queueAnswer("Here is a concise explanation.");
		const newest = anchors.at(-1)!;
		const res = await service.ask(chat.id, { anchor: anchorFor(newest.message, newest.tag), text: "Explain this?", quotes: [] });
		assert.equal(res.status, 200);
		const events = await readAll(res);
		assert.equal(events.at(-1)!.type, "done");

		assert.equal(captured.length, 1);
		const req = captured[0]!;
		assert.ok(requestBytes(req) <= AGY_MAX_INPUT_BYTES);
		const lesson = extractLesson(req.messages);
		assert.ok(lesson.startsWith(OMISSION_NOTE), "trimmed lesson must start with the omission note");
		assert.ok(lesson.includes(newest.tag), "newest segment must stay");
		assert.ok(!lesson.includes(anchors[0]!.tag), "oldest text must be omitted");

		const afterRecord = chatStore.getChat(chat.id)!;
		assert.deepEqual(afterRecord.messages, beforeMessages);
		assert.equal(afterRecord.sideChats![0]!.messages.length, 2);
		assert.ok(!JSON.stringify(afterRecord.sideChats).includes("Older lesson text is omitted"));
	});

	// plan 054 part 1: only as much as needed is left out — putting back the newest omitted block exceeds AGY_MAX_INPUT_BYTES
	it("omits only as many blocks as needed so putting back the newest omitted block exceeds the cap", async () => {
		const { service, engine, captured, queueAnswer } = setupHarness();
		const { messages, anchors } = makeLargeLesson(30, 10_000);
		const chat = chatStore.createChat("agy-minimal-trim");
		chatStore.saveMessages(chat.id, messages);

		queueAnswer();
		const newest = anchors.at(-1)!;
		const res = await service.ask(chat.id, { anchor: anchorFor(newest.message, newest.tag), text: "Why?", quotes: [] });
		assert.equal(res.status, 200);
		await readAll(res);

		const req = captured[0]!;
		const lesson = extractLesson(req.messages);
		// Blocks in document order: Learner_i, Teacher_i, Learner_i+1, ...
		const ordered = anchors.flatMap((a) => [
			{ marker: `LRN_${String(a.index).padStart(3, "0")}`, block: `### Learner\n\n${a.learnerText}` },
			{ marker: a.tag, block: `### Teacher\n\n${a.teacherText}` },
		]);
		const firstKeptPos = ordered.findIndex((o) => lesson.includes(o.marker));
		assert.ok(firstKeptPos > 0, "at least one block must be omitted");
		const omittedBlock = ordered[firstKeptPos - 1]!.block;
		assert.ok(!lesson.includes(ordered[firstKeptPos - 1]!.marker), "the block before the first kept one must be omitted");
		// The kept blocks keep their order.
		const seen = [...lesson.matchAll(/(?:TURN|LRN)_(\d+)/g)].map((m) => Number(m[1]));
		assert.ok(seen.every((n, i) => i === 0 || n >= seen[i - 1]!), "kept blocks must keep their order");

		// Putting back the newest omitted block must exceed the cap.
		const expandedLesson = lesson.replace(OMISSION_NOTE, `${OMISSION_NOTE}\n\n${omittedBlock}`);
		const expandedUserContent = firstUserText(req.messages).replace(lesson, expandedLesson);
		const expandedMessages = sideAnswerMessages([{ role: "user", text: expandedUserContent }], engine.model);
		assert.ok(
			antigravityRequestBytes(expandedMessages, "SIDE-INSTRUCTIONS") > AGY_MAX_INPUT_BYTES,
			"putting back the newest omitted block must exceed AGY_MAX_INPUT_BYTES",
		);
	});

	// plan 054 part 1: side question on an old segment after the cut -> that segment and its answered question stay, while newer blocks around it are left out
	it("preserves an old anchored segment and its answered question while omitting newer blocks around it", async () => {
		const { service, captured, queueAnswer } = setupHarness();
		const oldMsg = newUserMessage("BEFORE-CUT");
		const anchorMsg = assistant([
			text("OLD_ANCHOR_PROSE"),
			call("q-old", "quiz", { question: "OLD_ANCHOR_Q?", options: [{ label: "Yes", value: "yes" }, { label: "No", value: "no" }], correctAnswer: "yes" }),
		]);
		const anchorAnswer = result("q-old", "quiz", answeredQuiz("OLD_ANCHOR_Q?"));
		const cut = newCompactionMarker("PRIVATE-CUT-SUMMARY", { firstKeptMessageId: anchorMsg.id, tokensBefore: 1, at: new Date().toISOString() });
		const { messages: filler, anchors: fillerAnchors } = makeLargeLesson(25, 10_000);
		const chat = chatStore.createChat("agy-old-anchor");
		chatStore.saveMessages(chat.id, [oldMsg, cut, anchorMsg, anchorAnswer, ...filler]);

		queueAnswer();
		const res = await service.ask(chat.id, { anchor: anchorFor(anchorMsg, "OLD_ANCHOR_PROSE"), text: "About the old segment?", quotes: [] });
		assert.equal(res.status, 200);
		await readAll(res);

		const req = captured[0]!;
		assert.ok(requestBytes(req) <= AGY_MAX_INPUT_BYTES);
		const lesson = extractLesson(req.messages);
		assert.ok(lesson.includes("OLD_ANCHOR_PROSE"), "anchored old segment prose must stay");
		assert.ok(lesson.includes("OLD_ANCHOR_Q?"), "closing answered question of anchored segment must stay");
		assert.ok(!lesson.includes(fillerAnchors[0]!.tag), "newer blocks after the old segment must be omitted to fit");
		assert.ok(lesson.includes(fillerAnchors.at(-1)!.tag), "newest blocks must stay");
	});

	// plan 054 part 1: early open question and open practice problem stay without answer key or model solution
	it("preserves an early open question without its answer key", async () => {
		const { service, captured, queueAnswer } = setupHarness();
		// The open built-in question must be the newest assistant message to be open at all,
		// so the large removable text after it is learner text.
		const anchorMsg = assistant([text("EARLY_ANCHOR_PROSE")]);
		const openQMsg = assistant([
			text("Early intro."),
			call("q-open", "quiz", {
				type: "check",
				nodeId: "n1",
				question: "EARLY_OPEN_QUESTION?",
				options: [{ label: "Alpha", value: "a" }, { label: "Beta", value: "b" }],
				explanation: "SECRET_OPEN_EXPLANATION",
				correctAnswer: "a",
			}),
		]);
		const later = Array.from({ length: 30 }, (_, i) => bigLearner(`LATER_LEARNER_${i}`));
		const chat = chatStore.createChat("agy-open-question");
		chatStore.saveMessages(chat.id, [anchorMsg, newUserMessage("between"), openQMsg, ...later]);

		queueAnswer();
		const res = await service.ask(chat.id, { anchor: anchorFor(anchorMsg, "EARLY_ANCHOR_PROSE"), text: "Hint?", quotes: [] });
		assert.equal(res.status, 200);
		await readAll(res);

		const req = captured[0]!;
		assert.ok(requestBytes(req) <= AGY_MAX_INPUT_BYTES);
		const lesson = extractLesson(req.messages);
		assert.ok(lesson.includes("Older lesson text is omitted"), "setup must force trimming");
		assert.ok(!lesson.includes("LATER_LEARNER_0 "), "oldest removable text must be omitted");
		assert.ok(lesson.includes("EARLY_OPEN_QUESTION?"), "open question must stay");
		assert.ok(!lesson.includes("SECRET_OPEN_EXPLANATION"));
	});

	// plan 054 part 1: open practice problem stays without its model solution
	it("preserves an early open problem without its solution", async () => {
		const { service, captured, queueAnswer } = setupHarness();
		const anchorMsg = assistant([text("EARLY_ANCHOR_PROSE")]);
		const openProbMsg = assistant([
			call("p-open", "problem", { statement: "EARLY_OPEN_PROBLEM_STATEMENT", modelSolution: "SECRET_PROBLEM_SOLUTION" }),
		]);
		const openProbPose = result("p-open", "problem", null);
		const later = Array.from({ length: 30 }, (_, i) => bigLearner(`LATER_LEARNER_${i}`));
		const chat = chatStore.createChat("agy-open-problem");
		chatStore.saveMessages(chat.id, [anchorMsg, newUserMessage("between"), openProbMsg, openProbPose, ...later]);

		queueAnswer();
		const res = await service.ask(chat.id, { anchor: anchorFor(anchorMsg, "EARLY_ANCHOR_PROSE"), text: "Hint?", quotes: [] });
		assert.equal(res.status, 200);
		await readAll(res);

		const req = captured[0]!;
		assert.ok(requestBytes(req) <= AGY_MAX_INPUT_BYTES);
		const lesson = extractLesson(req.messages);
		assert.ok(lesson.includes("Older lesson text is omitted"), "setup must force trimming");
		assert.ok(!lesson.includes("LATER_LEARNER_0 "), "oldest removable text must be omitted");
		assert.ok(lesson.includes("EARLY_OPEN_PROBLEM_STATEMENT"), "open problem must stay");
		assert.ok(!lesson.includes("SECRET_PROBLEM_SOLUTION"));
	});

	// plan 054 part 1: the segment is all messages scanSideSegments assigns to the anchor; a learner message that closes it is not part of it
	it("keeps a multi-message anchored segment and omits the learner message that closes it", async () => {
		const { service, captured, queueAnswer } = setupHarness();
		const { messages: old, anchors: oldAnchors } = makeLargeLesson(5, 10_000);
		const part1 = assistant([text("ANCHOR_PART_ONE")]);
		const part2 = assistant([text("ANCHOR_PART_TWO")]);
		const closing = newUserMessage("CLOSING_LEARNER_MSG");
		const { messages: newer, anchors: newerAnchors } = makeLargeLesson(25, 10_000);
		const chat = chatStore.createChat("agy-multi-segment");
		chatStore.saveMessages(chat.id, [...old, part1, part2, closing, ...newer]);

		queueAnswer();
		const res = await service.ask(chat.id, { anchor: anchorFor(part1, "ANCHOR_PART_ONE"), text: "About this?", quotes: [] });
		assert.equal(res.status, 200);
		await readAll(res);

		const lesson = extractLesson(captured[0]!.messages);
		assert.ok(requestBytes(captured[0]!) <= AGY_MAX_INPUT_BYTES);
		assert.ok(!lesson.includes(oldAnchors[0]!.tag), "oldest text must be omitted");
		assert.ok(lesson.includes("ANCHOR_PART_ONE") && lesson.includes("ANCHOR_PART_TWO"), "every message of the segment must stay");
		assert.ok(!lesson.includes("CLOSING_LEARNER_MSG"), "the learner message closing the segment is removable");
		assert.ok(lesson.includes(newerAnchors.at(-1)!.tag), "newest text must stay");
		assert.ok(lesson.indexOf("ANCHOR_PART_ONE") < lesson.indexOf("ANCHOR_PART_TWO"));
		assert.ok(lesson.indexOf("ANCHOR_PART_TWO") < lesson.indexOf(newerAnchors.at(-1)!.tag), "kept blocks keep their order");
	});

	// plan 054 part 1: lesson with compaction cut -> exactly one Earlier session history block, with the new omission text
	it("replaces the compaction history notice so there is exactly one Earlier session history block with the new text", async () => {
		const { service, captured, queueAnswer } = setupHarness();
		const oldMsg = newUserMessage("PRE_COMPACTION_OLD_TEXT");
		const { messages: keptTurns, anchors } = makeLargeLesson(30, 10_000);
		const cut = newCompactionMarker("PRIVATE_SUMMARY_SECRET", { firstKeptMessageId: keptTurns[0]!.id, tokensBefore: 1, at: new Date().toISOString() });
		const chat = chatStore.createChat("agy-compacted");
		chatStore.saveMessages(chat.id, [oldMsg, cut, ...keptTurns]);

		queueAnswer();
		const newest = anchors.at(-1)!;
		const res = await service.ask(chat.id, { anchor: anchorFor(newest.message, newest.tag), text: "Clarify?", quotes: [] });
		assert.equal(res.status, 200);
		await readAll(res);

		const lesson = extractLesson(captured[0]!.messages);
		assert.equal((lesson.match(/### Earlier session history/g) ?? []).length, 1);
		assert.ok(lesson.includes("Older lesson text is omitted because this request has a size limit."));
		assert.ok(!lesson.includes("Earlier history is omitted after compaction"));
		assert.ok(!lesson.includes("PRIVATE_SUMMARY_SECRET"));
		assert.ok(!lesson.includes("PRE_COMPACTION_OLD_TEXT"));
	});

	// plan 054 part 1: follow-up in the same thread with quotes and unsubmitted working -> still <= AGY_MAX_INPUT_BYTES, with both in the request
	it("keeps a follow-up, quotes, and unsubmitted working in the request while staying at or under the cap", async () => {
		const { service, captured, queueAnswer } = setupHarness();
		const { messages, anchors } = makeLargeLesson(30, 10_000);
		const chat = chatStore.createChat("agy-followup");
		chatStore.saveMessages(chat.id, messages);
		const newest = anchors.at(-1)!;

		// Earlier thread turn, quote and working are each ~15 KB: more than the slack
		// one omitted block can leave, so they must be counted when fitting.
		queueAnswer(`FIRST_ANSWER_START ${"f".repeat(15_000)} FIRST_ANSWER_END`);
		const firstEvents = await readAll(await service.ask(chat.id, { anchor: anchorFor(newest.message, newest.tag), text: "First?", quotes: [] }));
		const threadId = firstEvents.at(-1)!.thread!.id;

		queueAnswer("Follow-up answer.");
		const res = await service.ask(chat.id, {
			threadId,
			text: "What about this part?",
			quotes: [`FOLLOWUP_QUOTED_PASSAGE ${"q".repeat(15_000)}`],
			working: `UNSUBMITTED_WORKING_DRAFT ${"w".repeat(15_000)}`,
		});
		assert.equal(res.status, 200);
		await readAll(res);

		const req = captured[1]!;
		const bytes = requestBytes(req);
		assert.ok(bytes <= AGY_MAX_INPUT_BYTES);
		assert.ok(bytes > AGY_MAX_INPUT_BYTES - 11_000, "only as much as needed is left out");
		const serialized = JSON.stringify(req.messages);
		assert.ok(serialized.includes("FIRST_ANSWER_END"));
		assert.ok(serialized.includes("FOLLOWUP_QUOTED_PASSAGE"));
		assert.ok(serialized.includes("UNSUBMITTED_WORKING_DRAFT"));
		assert.ok(!extractLesson(req.messages).includes(anchors[0]!.tag));
	});

	// plan 054 part 1: multi-byte text (umlauts, formulas) -> measured in bytes, not characters
	it("measures request size in UTF-8 bytes rather than characters for multi-byte text", async () => {
		const { service, captured, queueAnswer } = setupHarness();
		// "äöüß∑∫∂→" is 8 UTF-16 chars, 17 UTF-8 bytes (>2 bytes/char).
		// 18 turns * ~6,000 chars = ~108,000 chars (< 192,000 chars), but ~230,000 bytes (> 192,000 bytes).
		const unit = "äöüß∑∫∂→";
		const chunk = unit.repeat(750); // 6,000 chars, 12,750 bytes
		const messages: LhMessage[] = [];
		const anchors: { message: LhMessage; tag: string }[] = [];
		for (let i = 0; i < 18; i++) {
			const tag = `MB_${String(i).padStart(2, "0")}`;
			messages.push(newUserMessage(`Turn ${i}`));
			const msg = assistant([text(`${tag} ${chunk}`)]);
			messages.push(msg);
			anchors.push({ message: msg, tag });
		}
		const fullChars = sideChatLessonDocument(messages).length;
		assert.ok(fullChars < AGY_MAX_INPUT_BYTES, `test setup must be under ${AGY_MAX_INPUT_BYTES} chars (was ${fullChars})`);

		const chat = chatStore.createChat("agy-multibyte");
		chatStore.saveMessages(chat.id, messages);

		queueAnswer();
		const newest = anchors.at(-1)!;
		const res = await service.ask(chat.id, { anchor: anchorFor(newest.message, newest.tag), text: "Explain?", quotes: [] });
		assert.equal(res.status, 200);
		await readAll(res);

		const req = captured[0]!;
		assert.ok(requestBytes(req) <= AGY_MAX_INPUT_BYTES);
		const lesson = extractLesson(req.messages);
		assert.ok(lesson.startsWith(OMISSION_NOTE), "multi-byte lesson exceeding byte cap must be trimmed even when under 192,000 chars");
		assert.ok(!lesson.includes(anchors[0]!.tag));
		assert.ok(lesson.includes(newest.tag));
	});

	// plan 054 part 1: trimming happens before context-window check so a lesson exceeding contextWindow untrimmed is answered
	it("answers a lesson so long that the context-window check would refuse it untrimmed", async () => {
		const { service, captured, queueAnswer } = setupHarness({ contextWindow: 150_000, maxTokens: 8_192 });
		// ~700 KB -> ~175,000 estimated tokens (> 150,000 - 8,192 = 141,808).
		const { messages, anchors } = makeLargeLesson(70, 10_000);
		const chat = chatStore.createChat("agy-over-window");
		chatStore.saveMessages(chat.id, messages);

		queueAnswer();
		const newest = anchors.at(-1)!;
		const res = await service.ask(chat.id, { anchor: anchorFor(newest.message, newest.tag), text: "Summary?", quotes: [] });
		assert.equal(res.status, 200);
		const events = await readAll(res);
		assert.equal(events.at(-1)!.type, "done");
		assert.ok(requestBytes(captured[0]!) <= AGY_MAX_INPUT_BYTES);
	});

	// plan 054 part 1: thread itself over the cap -> refused with antigravitySideTooLargeMessage, status 400, nothing sent or saved
	it("refuses when the thread itself exceeds the cap without sending or saving anything", async () => {
		const { service, captured } = setupHarness();
		const msg = assistant([text("Short lesson.")]);
		const chat = chatStore.createChat("agy-thread-too-large");
		chatStore.saveMessages(chat.id, [msg]);
		const hugeThread: SideChatThread = {
			id: `side_${msg.id}`,
			anchor: anchorFor(msg, "Short lesson."),
			open: true,
			createdAt: new Date().toISOString(),
			messages: [
				{ id: "m1", role: "user", text: "q1", at: "" },
				{ id: "m2", role: "assistant", text: "x".repeat(200_000), at: "" },
			],
		};
		chatStore.updateSideChats(chat.id, () => [hugeThread]);

		const res = await service.ask(chat.id, { threadId: hugeThread.id, text: "More?", quotes: [] });
		assert.equal(res.status, 400);
		const body = (await res.json()) as { error?: string };
		assert.match(body.error ?? "", /This side conversation is too large for the Antigravity CLI/);
		assert.equal(captured.length, 0, "nothing sent to model");
		assert.equal(chatStore.getChat(chat.id)!.sideChats![0]!.messages.length, 2, "new question not saved");
	});

	// plan 054 part 1: same 300 KB lesson on another provider with a large window -> full document without the omission note
	it("sends the full ~300 KB document without the omission note on another provider with a large window", async () => {
		const { service, captured, queueAnswer } = setupHarness({ provider: "anthropic", contextWindow: 1_000_000, maxTokens: 8_192 });
		const { messages, anchors } = makeLargeLesson(30, 10_000);
		const chat = chatStore.createChat("other-provider-300kb");
		chatStore.saveMessages(chat.id, messages);

		queueAnswer();
		const newest = anchors.at(-1)!;
		const res = await service.ask(chat.id, { anchor: anchorFor(newest.message, newest.tag), text: "Explain?", quotes: [] });
		assert.equal(res.status, 200);
		await readAll(res);

		const lesson = extractLesson(captured[0]!.messages);
		assert.equal(lesson, sideChatLessonDocument(messages));
		assert.ok(!lesson.includes("Older lesson text is omitted because this request has a size limit."));
	});

	// plan 054 part 1: a request exactly at the cap fits and is not trimmed
	it("does not trim an agy request that is exactly at the byte cap", async () => {
		const run = async (provider: string, padBytes: number) => {
			const { service, captured, queueAnswer } = setupHarness({ provider, contextWindow: 1_000_000 });
			const msg = assistant([text(`EXACT_CAP ${"a".repeat(padBytes)}`)]);
			const messages = [newUserMessage("hello"), msg];
			const chat = chatStore.createChat("agy-exact-cap");
			chatStore.saveMessages(chat.id, messages);
			queueAnswer();
			const res = await service.ask(chat.id, { anchor: anchorFor(msg, "EXACT_CAP"), text: "Explain?", quotes: [] });
			assert.equal(res.status, 200);
			await readAll(res);
			return { req: captured[0]!, messages };
		};
		const probe = await run("anthropic", 150_000);
		const pad = 150_000 + (AGY_MAX_INPUT_BYTES - requestBytes(probe.req));
		const { req, messages } = await run(ANTIGRAVITY_PROVIDER, pad);
		assert.equal(requestBytes(req), AGY_MAX_INPUT_BYTES);
		const lesson = extractLesson(req.messages);
		assert.equal(lesson, sideChatLessonDocument(messages));
		assert.ok(!lesson.includes("Older lesson text is omitted"));
	});

	// plan 054 part 1: unsubmitted working goes on the final question turn, not the lesson turn
	it("appends the unsubmitted working to the last turn only", async () => {
		const { service, captured, queueAnswer } = setupHarness();
		const msg = assistant([text("WORKING_ANCHOR")]);
		const chat = chatStore.createChat("agy-working-last");
		chatStore.saveMessages(chat.id, [newUserMessage("hi"), msg]);
		queueAnswer("First reply.");
		const firstEvents = await readAll(await service.ask(chat.id, { anchor: anchorFor(msg, "WORKING_ANCHOR"), text: "First?", quotes: [] }));
		const threadId = firstEvents.at(-1)!.thread!.id;
		queueAnswer("Second reply.");
		const res = await service.ask(chat.id, { threadId, text: "Second?", quotes: [], working: "MY_DRAFT_WORKING" });
		assert.equal(res.status, 200);
		await readAll(res);
		const users = captured[1]!.messages.filter((m) => m.role === "user");
		assert.ok(users.length >= 2);
		const textOf = (m: Message) => (typeof m.content === "string" ? m.content : (m.content as { type: string; text?: string }[]).map((p) => p.text ?? "").join(""));
		assert.ok(!textOf(users[0]!).includes("MY_DRAFT_WORKING"), "first turn must not carry the working");
		assert.ok(textOf(users.at(-1)!).includes("MY_DRAFT_WORKING"), "last turn carries the working");
	});

	// plan 054 part 1: agy request under the cap -> full document, unchanged
	it("sends the full document unchanged when an agy request is already under the cap", async () => {
		const { service, captured, queueAnswer } = setupHarness();
		const { messages, anchors } = makeLargeLesson(2, 500);
		const chat = chatStore.createChat("agy-under-cap");
		chatStore.saveMessages(chat.id, messages);

		queueAnswer();
		const newest = anchors.at(-1)!;
		const res = await service.ask(chat.id, { anchor: anchorFor(newest.message, newest.tag), text: "Explain?", quotes: [] });
		assert.equal(res.status, 200);
		await readAll(res);

		const lesson = extractLesson(captured[0]!.messages);
		assert.equal(lesson, sideChatLessonDocument(messages));
		assert.ok(!lesson.includes("Older lesson text is omitted because this request has a size limit."));
	});
});
