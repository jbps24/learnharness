import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { breakState, breakSuggestionStates, breakTimings, type BreakSuggestion } from "../src/core/breaks.ts";
import { copyImmutableData } from "../src/core/immutable-data.ts";
import {
	newBreakEndedMessage,
	newBreakNoteMessage,
	newBreakSkippedMessage,
	newBreakTakenMessage,
	newUserMessage,
	type LhMessage,
} from "../src/core/native-messages.ts";
import { BREAK_DEFAULTS } from "../src/core/settings.ts";
import { projectView, type LhViewPart } from "../src/core/view.ts";

const MIN = 60_000;
const TIMINGS = breakTimings(BREAK_DEFAULTS);

const userAt = (id: string, timestamp: number): LhMessage => ({
	...newUserMessage(`u_${id}`),
	id,
	timestamp,
});

const assistantTextAt = (id: string, timestamp: number): LhMessage =>
	({
		id,
		role: "assistant",
		content: [{ type: "text", text: "ok" }],
		stopReason: "stop",
		timestamp,
	}) as never;

const suggestBreakPair = (
	callId: string,
	requestedBy: "window" | "learner",
	timestamp: number,
	opts?: { ok?: boolean; isError?: boolean; oneMoreQuestion?: boolean },
): LhMessage[] => {
	const ok = opts?.ok ?? true;
	const isError = opts?.isError ?? false;
	return [
		({
			id: `a_${callId}`,
			role: "assistant",
			content: [
				{
					type: "toolCall",
					id: callId,
					name: "suggest_break",
					arguments: {
						requestedBy,
						...(opts?.oneMoreQuestion ? { oneMoreQuestion: true } : {}),
					},
				},
			],
			stopReason: "toolUse",
			timestamp,
		}) as never,
		({
			id: `r_${callId}`,
			role: "toolResult",
			toolCallId: callId,
			toolName: "suggest_break",
			content: [{ type: "text", text: isError ? "error" : ok ? "ok" : "refused" }],
			details: { ok },
			isError,
			timestamp,
		}) as never,
	];
};

const answeredQuizGroup = (index: number, timestamp: number): LhMessage[] => {
	const callId = `quiz_${index}`;
	return [
		userAt(`uq_${index}`, timestamp),
		({
			id: `aq_${index}`,
			role: "assistant",
			content: [
				{
					type: "toolCall",
					id: callId,
					name: "quiz",
					arguments: { question: `Q${index}?`, options: ["A", "B"], correctIndex: 0 },
				},
			],
			stopReason: "toolUse",
			timestamp: timestamp + 100,
		}) as never,
		({
			id: `rq_${index}`,
			role: "toolResult",
			toolCallId: callId,
			toolName: "quiz",
			content: [{ type: "text", text: "A" }],
			details: { selectedIndex: 0 },
			isError: false,
			timestamp: timestamp + 200,
		}) as never,
	];
};

const isOkBreakResult = (m: LhMessage): boolean =>
	m.role === "toolResult" && m.toolName === "suggest_break" && !m.isError && (m.details as { ok?: boolean } | null)?.ok !== false;

function oracleBreakSuggestionStates(messages: readonly LhMessage[]): Map<number, BreakSuggestion> {
	const okIndices: number[] = [];
	for (let i = 0; i < messages.length; i++) {
		if (isOkBreakResult(messages[i]!)) okIndices.push(i);
	}
	const expected = new Map<number, BreakSuggestion>();
	for (let k = 0; k < okIndices.length; k++) {
		const index = okIndices[k]!;
		const end = k + 1 < okIndices.length ? okIndices[k + 1]! : messages.length;
		const latest = breakState(messages.slice(0, end), undefined, TIMINGS, true, 0).latest;
		if (latest) expected.set(index, latest);
	}
	return expected;
}

function hasOneMoreQuestionCall(messages: readonly LhMessage[], index: number, toolCallId: string): boolean {
	for (let i = index - 1; i >= 0; i--) {
		const m = messages[i]!;
		if (m.role !== "assistant") continue;
		for (let c = m.content.length - 1; c >= 0; c--) {
			const block = m.content[c]!;
			if (block.type === "toolCall" && block.id === toolCallId && block.name === "suggest_break") {
				return (block.arguments as { oneMoreQuestion?: unknown } | null)?.oneMoreQuestion === true;
			}
		}
	}
	return false;
}

function oracleBreakParts(messages: readonly LhMessage[]): Array<Record<string, unknown>> {
	const oracle = oracleBreakSuggestionStates(messages);
	const out: Array<Record<string, unknown>> = [];
	for (const [index, s] of oracle.entries()) {
		const data: Record<string, unknown> = {
			toolCallId: s.toolCallId,
			state: s.outcome === "pending" ? "offered" : s.outcome,
		};
		if (s.takenAt !== undefined) data.takenAt = s.takenAt;
		if (s.lengthMinutes !== undefined) data.lengthMinutes = s.lengthMinutes;
		if (s.breakMs !== undefined) data.breakMs = s.breakMs;
		if (hasOneMoreQuestionCall(messages, index, s.toolCallId)) data.oneMoreQuestion = true;
		out.push(data);
	}
	return out;
}

const TRANSCRIPTS: Array<{ name: string; rule: string; messages: LhMessage[] }> = [
	{
		name: "no suggestion",
		rule: "plan 037 part 3: differential check with no suggest_break results",
		messages: [userAt("u1", 0), assistantTextAt("a1", 1_000), userAt("u2", 2 * MIN)],
	},
	{
		name: "one pending suggestion",
		rule: "plan 037 part 3: differential check with one pending suggest_break result",
		messages: [userAt("u1", 0), ...suggestBreakPair("sb_1", "learner", 5 * MIN)],
	},
	{
		name: "taken (with lengthMinutes), then ended (with breakMs)",
		rule: "plan 037 part 3: differential check for break-taken with lengthMinutes followed by break-ended with breakMs",
		messages: [
			userAt("u1", 0),
			...suggestBreakPair("sb_1", "learner", 10 * MIN),
			newBreakTakenMessage("sb_1", 10, 10 * MIN),
			newBreakEndedMessage("sb_1", 8 * MIN, "back", 18 * MIN),
		],
	},
	{
		name: "skipped by a later learner action",
		rule: "plan 037 part 3: differential check for a pending suggestion skipped by a later learner action",
		messages: [
			userAt("u1", 0),
			...suggestBreakPair("sb_1", "window", 42 * MIN),
			userAt("u2", 44 * MIN),
		],
	},
	{
		name: "skipped by a break-skipped marker",
		rule: "plan 037 part 3: differential check for a pending suggestion skipped by a break-skipped marker",
		messages: [
			userAt("u1", 0),
			...suggestBreakPair("sb_1", "window", 42 * MIN),
			newBreakSkippedMessage("sb_1", 43 * MIN),
		],
	},
	{
		name: "refused (details.ok === false) and errored suggestion between two ok ones",
		rule: "plan 037 part 3: differential check with refused and errored suggest_break results between two ok ones",
		messages: [
			userAt("u1", 0),
			...suggestBreakPair("sb_ok1", "learner", 5 * MIN),
			...suggestBreakPair("sb_refused", "learner", 6 * MIN, { ok: false, isError: false }),
			...suggestBreakPair("sb_err", "learner", 7 * MIN, { ok: true, isError: true }),
			...suggestBreakPair("sb_ok2", "learner", 8 * MIN),
		],
	},
	{
		name: "one-more-question offer",
		rule: "plan 037 part 3: differential check for a oneMoreQuestion suggest_break offer",
		messages: [
			userAt("u1", 0),
			newBreakNoteMessage("window", "window", undefined, 45 * MIN),
			...suggestBreakPair("sb_omq", "window", 46 * MIN, { oneMoreQuestion: true }),
		],
	},
	{
		name: "window-requested offer, then a re-offer after a skip",
		rule: "plan 037 part 3: differential check for a window-requested offer, skip, and re-offer",
		messages: [
			userAt("u1", 0),
			newBreakNoteMessage("window", "window", undefined, 45 * MIN),
			...suggestBreakPair("sb_1", "window", 46 * MIN),
			newBreakSkippedMessage("sb_1", 47 * MIN),
			newBreakNoteMessage("window", "window", undefined, 67 * MIN),
			...suggestBreakPair("sb_2", "window", 68 * MIN),
		],
	},
	{
		name: "break-ended reset",
		rule: "plan 037 part 3: differential check for a break-ended reset followed by another suggestion",
		messages: [
			userAt("u1", 0),
			...suggestBreakPair("sb_1", "window", 45 * MIN),
			newBreakTakenMessage("sb_1", 10, 45 * MIN),
			newBreakEndedMessage("sb_1", 10 * MIN, "back", 55 * MIN),
			...suggestBreakPair("sb_2", "learner", 60 * MIN),
		],
	},
	{
		name: "long away gap (over resetMs) between two suggestions",
		rule: "plan 037 part 3: differential check for a gap exceeding resetMs between two suggestions",
		messages: [
			userAt("u1", 0),
			...suggestBreakPair("sb_1", "learner", 5 * MIN),
			userAt("u2", 5 * MIN + TIMINGS.resetMs + 5 * MIN),
			...suggestBreakPair("sb_2", "learner", 5 * MIN + TIMINGS.resetMs + 6 * MIN),
		],
	},
];

describe("breakSuggestionStates", () => {
	for (const t of TRANSCRIPTS) {
		it(`matches breakState oracle for ${t.name}`, () => {
			// ${t.rule}
			const expected = oracleBreakSuggestionStates(t.messages);
			const actual = breakSuggestionStates(t.messages);
			assert.equal(actual.size, expected.size);
			assert.deepEqual(
				[...actual.entries()].sort((a, b) => a[0] - b[0]),
				[...expected.entries()].sort((a, b) => a[0] - b[0]),
			);
		});
	}
});

describe("projectView break dividers", () => {
	for (const t of TRANSCRIPTS) {
		it(`preserves projectView and data-break payloads for ${t.name}`, () => {
			// plan 037 part 3: projectView(t) deep-equals projectView of a structural non-owned copy and data-break parts carry oracle-derived fields
			const owned = copyImmutableData(t.messages);
			const nonOwnedCopy = structuredClone(t.messages);
			const viewOwned = projectView(owned);
			const viewCopy = projectView(nonOwnedCopy);
			assert.deepEqual(viewOwned, viewCopy);

			const breakParts = viewOwned
				.flatMap((m) => m.parts)
				.filter((p): p is LhViewPart & { data: Record<string, unknown> } => p.type === "data-break")
				.map((p) => p.data);
			assert.deepEqual(breakParts, oracleBreakParts(t.messages));
		});
	}

	// plan 037 part 3: 20,000 messages with 6,000 answered quizzes and 40 ok suggestions; projectView on a plain array finishes in under 500 ms
	it("projects 20,000 messages with 6,000 answered quizzes and 40 ok suggestions in under 500 ms", () => {
		const messages: LhMessage[] = [];
		let ts = 0;
		let suggestionCount = 0;
		for (let q = 0; q < 6_000; q++) {
			messages.push(...answeredQuizGroup(q, ts));
			ts += 1_000;
			if ((q + 1) % 150 === 0 && suggestionCount < 40) {
				suggestionCount++;
				messages.push(...suggestBreakPair(`sb_scale_${suggestionCount}`, "learner", ts));
				ts += 1_000;
			}
		}
		for (let i = 0; i < 960; i++) {
			messages.push(userAt(`u_pad_${i}`, ts), assistantTextAt(`a_pad_${i}`, ts + 100));
			ts += 1_000;
		}
		assert.equal(messages.length, 20_000);
		assert.equal(suggestionCount, 40);

		const start = performance.now();
		const view = projectView(messages);
		const elapsedMs = performance.now() - start;

		const breakCount = view.flatMap((m) => m.parts).filter((p) => p.type === "data-break").length;
		assert.equal(breakCount, 40);
		assert.ok(elapsedMs < 500, `expected projectView to finish in < 500 ms, took ${elapsedMs.toFixed(1)} ms`);
	});
});
