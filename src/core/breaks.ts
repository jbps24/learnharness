import type { SideChatThread } from "./contracts/chat.ts";
import { ImmutableReadCache } from "./immutable-data.ts";
import { BREAK_DEFAULTS } from "./settings.ts";
import {
	hasProbeDone,
	inputCausesOf,
	newBreakNoteMessage,
	type NativeInputCause,
	type LhMarkerMessage,
	type LhMessage,
} from "./native-messages.ts";

export interface BreakTimings {
	intervalMs: number;
	lengthMs: number;
	resetMs: number;
	leadMs: number;
	reofferMs: number;
}

const MINUTE_MS = 60_000;

/** The break window's timings: it opens at the interval (no lead) and is
 *  re-offered 20 minutes after a skip. */
export function breakTimings(s: { intervalMinutes: number; lengthMinutes: number; resetMinutes: number }): BreakTimings {
	return {
		intervalMs: s.intervalMinutes * MINUTE_MS,
		lengthMs: s.lengthMinutes * MINUTE_MS,
		resetMs: s.resetMinutes * MINUTE_MS,
		leadMs: 0,
		reofferMs: 20 * MINUTE_MS,
	};
}

export interface LearningClock {
	learningMs: number;
	startedAt: number | null;
	awayMs: number | null;
}

export interface BreakSuggestion {
	toolCallId: string;
	requestedBy: "window" | "learner";
	outcome: "pending" | "taken" | "skipped" | "ended";
	takenAt?: number;
	lengthMinutes?: number;
	breakMs?: number;
}

export interface BreakState {
	window: { id: string; openedAtMs: number; escalated: boolean; noteInContext: boolean; answeredSince: boolean } | null;
	latest: BreakSuggestion | null;
	skipsInRow: number;
	nextOpenAtMs: number | null;
	/** The latest skip was of a oneMoreQuestion suggestion and no window opened since. */
	oneMoreSkip: boolean;
}

export function windowNoteText(timings: BreakTimings): string {
	const interval = Math.round(timings.intervalMs / MINUTE_MS);
	return `[Session note] The learner has been learning for about ${interval} minutes. In this turn, respond to their input in one line, then suggest a short break instead of going on: say so in one line, call suggest_break with requestedBy "window" and end your turn. Mid-node is fine. If exactly one question remains until the current node is closed, you may instead offer it first: say in one line that one question would close the node and ask whether they want to answer it before the break, then call suggest_break with requestedBy "window" and oneMoreQuestion true.`;
}

export const ESCALATION_NOTE_TEXT =
	"[Session note] A break is overdue. In this turn, respond to the learner's input in one line, then suggest the break.";

export function awayNoteText(awayMs: number): string {
	return `[Session note] The learner is back after ${formatAway(awayMs)} away. If it helps, re-orient them in one line (where we are, what's next), then continue.`;
}

/** "2 h 14 min", "18 min". */
export function formatAway(ms: number): string {
	const totalMinutes = Math.floor(ms / MINUTE_MS);
	const hours = Math.floor(totalMinutes / 60);
	const minutes = totalMinutes % 60;
	if (hours >= 24) {
		const days = Math.floor(hours / 24);
		const restHours = hours % 24;
		return restHours > 0 ? `${days} d ${restHours} h` : `${days} d`;
	}
	if (hours > 0) return minutes > 0 ? `${hours} h ${minutes} min` : `${hours} h`;
	return `${minutes} min`;
}

const isBreakMarker = (m: LhMessage): boolean =>
	m.role === "custom" && (m.customType === "break-note" || m.customType === "break-taken" || m.customType === "break-skipped" || m.customType === "break-ended");

const sideUserTimes = (sideChats: readonly SideChatThread[] | undefined): number[] =>
	(sideChats ?? []).flatMap((t) => t.messages.filter((m) => m.role === "user").map((m) => Date.parse(m.at)));

export function learnerActivityTimes(
	messages: readonly LhMessage[],
	sideChats: readonly SideChatThread[] | undefined,
): number[] {
	const causes = inputCausesOf(messages);
	const times = messages.flatMap((m, i) => (causes[i] === "learner" ? [m.timestamp] : []));
	return [...times, ...sideUserTimes(sideChats)].sort((a, b) => a - b);
}

interface ClockVisit {
	/** The main-transcript message just processed, or null for a side-chat action. */
	index: number | null;
	time: number;
	reset: boolean;
	/** The clock start after processing (null before any learner action). */
	startedAt: number | null;
}

/** Replays the transcript for the learning clock; `visit` sees every message
 *  and side-chat action after it was applied. Returns the clock state at the end. */
function replayClock(
	messages: readonly LhMessage[],
	sideChats: readonly SideChatThread[] | undefined,
	resetMs: number,
	causes: readonly NativeInputCause[],
	visit?: (v: ClockVisit) => void,
): { startedAt: number | null; activityEnd: number | null; trigger: "learner" | "automatic" | null } {
	let startedAt: number | null = null;
	let activityEnd: number | null = null;
	let trigger: "learner" | "automatic" | null = null;
	const side = sideUserTimes(sideChats).sort((a, b) => a - b);
	let sideAt = 0;

	const act = (time: number, forceReset: boolean): boolean => {
		const reset = forceReset || startedAt === null || (activityEnd !== null && time - activityEnd >= resetMs);
		if (reset) startedAt = time;
		activityEnd = forceReset || activityEnd === null ? time : Math.max(activityEnd, time);
		return reset;
	};
	const drainSide = (until: number): void => {
		while (sideAt < side.length && side[sideAt]! < until) {
			const time = side[sideAt++]!;
			const reset = act(time, false);
			visit?.({ index: null, time, reset, startedAt });
		}
	};

	for (let i = 0; i < messages.length; i++) {
		const m = messages[i]!;
		drainSide(m.timestamp);
		const cause = causes[i];
		let reset = false;
		if (m.role === "custom" && m.customType === "break-ended") {
			act(m.timestamp, true);
			reset = true;
			trigger = "learner";
		} else if (m.role === "custom" && m.customType === "clock-reset") {
			act(m.timestamp, true);
			reset = true;
		} else if (cause === "learner") {
			reset = act(m.timestamp, false);
			// The return turn after Take is not learner activity (plan 027): the learner stays away while it runs.
			trigger = m.role === "custom" && m.customType === "break-taken" ? "automatic" : "learner";
		} else if (cause === "automatic") {
			trigger = "automatic";
		} else if ((m.role === "assistant" || m.role === "toolResult") && trigger === "learner") {
			const end = m.timestamp + ((m as { durationMs?: number }).durationMs ?? 0);
			activityEnd = Math.max(activityEnd ?? end, end);
		}
		visit?.({ index: i, time: m.timestamp, reset, startedAt });
	}
	drainSide(Number.POSITIVE_INFINITY);
	return { startedAt, activityEnd, trigger };
}

export function learningClock(
	messages: readonly LhMessage[],
	sideChats: readonly SideChatThread[] | undefined,
	timings: BreakTimings,
	now: number,
	opts?: { turnRunning?: boolean },
): LearningClock {
	const replayed = replayClock(messages, sideChats, timings.resetMs, inputCausesOf(messages));
	const { startedAt } = replayed;
	let { activityEnd } = replayed;
	if (opts?.turnRunning && replayed.trigger === "learner" && activityEnd !== null) activityEnd = Math.max(activityEnd, now);
	if (activityEnd !== null && now - activityEnd >= timings.resetMs) {
		return { learningMs: 0, startedAt: now, awayMs: now - activityEnd };
	}
	return { learningMs: startedAt === null ? 0 : now - startedAt, startedAt, awayMs: null };
}

const ID_OF = (m: LhMarkerMessage, key: string): string | undefined =>
	(m.details as Record<string, unknown> | null)?.[key] as string | undefined;

type BreakWindow = { id: string; openedAtMs: number; escalated: boolean; noteIdx: number; answeredSince: boolean };

/** The break fold: one replay of the transcript. `afterMessage` sees `latest`
 *  right after message `index` has been folded in. */
function foldBreakState(
	messages: readonly LhMessage[],
	sideChats: readonly SideChatThread[] | undefined,
	timings: BreakTimings,
	afterMessage?: (index: number, latest: BreakSuggestion | null) => void,
): {
	window: BreakWindow | null;
	latest: BreakSuggestion | null;
	skipsInRow: number;
	nextOpenAtMs: number | null;
	oneMoreSkip: boolean;
	activityEnd: number | null;
} {
	const firstOpenMs = timings.intervalMs - timings.leadMs;
	let window: { id: string; openedAtMs: number; escalated: boolean; noteIdx: number; answeredSince: boolean } | null = null;
	let latest: BreakSuggestion | null = null;
	let skipsInRow = 0;
	let nextOpenAtMs: number | null = firstOpenMs;
	const requestedBy = new Map<string, "window" | "learner">();
	const oneMore = new Set<string>();
	let oneMoreSkip = false;
	const skipped = (pending: BreakSuggestion, learning: number): void => {
		if (oneMore.has(pending.toolCallId)) {
			oneMoreSkip = true;
			nextOpenAtMs = learning;
		} else if (pending.requestedBy === "window") {
			skipsInRow++;
			nextOpenAtMs = learning + timings.reofferMs;
		}
	};

	const learningAt = (time: number, startedAt: number | null) => (startedAt === null ? 0 : time - startedAt);

	const causes = inputCausesOf(messages);
	const { activityEnd } = replayClock(messages, sideChats, timings.resetMs, causes, (v) => {
		const m = v.index === null ? null : messages[v.index]!;
		const learning = learningAt(v.time, v.startedAt);
		if (m) {
			if (m.role === "assistant") {
				for (const block of m.content) {
					if (block.type === "toolCall" && block.name === "suggest_break") {
						const args = block.arguments as { requestedBy?: string; oneMoreQuestion?: boolean } | null;
						requestedBy.set(block.id, args?.requestedBy === "window" ? "window" : "learner");
						if (args?.oneMoreQuestion === true) oneMore.add(block.id);
					}
				}
			} else if (m.role === "toolResult") {
				const ok = m.toolName === "suggest_break" && !m.isError && (m.details as { ok?: boolean } | null)?.ok !== false;
				if (ok) {
					window = null;
					latest = { toolCallId: m.toolCallId, requestedBy: requestedBy.get(m.toolCallId) ?? "learner", outcome: "pending" };
				}
			} else if (m.role === "custom") {
				if (m.customType === "break-note") {
					const kind = ID_OF(m, "kind");
					const windowId = ID_OF(m, "windowId");
					if (kind === "window") {
						if (window && window.id === windowId) {
							window.noteIdx = v.index!;
							window.answeredSince = false;
						} else window = { id: windowId ?? m.id, openedAtMs: learning, escalated: false, noteIdx: v.index!, answeredSince: false };
						oneMoreSkip = false;
					} else if (kind === "escalation" && window && window.id === windowId) {
						window.escalated = true;
					}
				} else if (latest && ID_OF(m, "toolCallId") === latest.toolCallId) {
					if (m.customType === "break-taken" && latest.outcome === "pending") {
						const lengthMinutes = (m.details as { lengthMinutes?: number } | null)?.lengthMinutes;
						latest = { ...latest, outcome: "taken", takenAt: m.timestamp, lengthMinutes };
					} else if (m.customType === "break-skipped" && latest.outcome === "pending") {
						latest = { ...latest, outcome: "skipped" };
						skipped(latest, learning);
					} else if (m.customType === "break-ended") {
						const breakMs = (m.details as { breakMs?: number } | null)?.breakMs;
						latest = { ...latest, outcome: "ended", breakMs };
					}
				}
			}
			// A main-transcript learner action that is not a break marker declines a pending suggestion.
			if (latest && (latest as BreakSuggestion).outcome === "pending" && !isBreakMarker(m) && causes[v.index!] === "learner") {
				const pending = latest as BreakSuggestion;
				latest = { ...pending, outcome: "skipped" };
				skipped(pending, learning);
			}
			const open = window as { noteIdx: number; answeredSince: boolean } | null;
			if (open && v.index! > open.noteIdx && !isBreakMarker(m) && causes[v.index!] === "learner") open.answeredSince = true;
		}
		if (v.reset) {
			window = null;
			skipsInRow = 0;
			oneMoreSkip = false;
			nextOpenAtMs = firstOpenMs;
		}
		if (m && afterMessage) afterMessage(v.index!, latest as BreakSuggestion | null);
	});
	return { window, latest, skipsInRow, nextOpenAtMs, oneMoreSkip, activityEnd };
}

export function breakState(
	messages: readonly LhMessage[],
	sideChats: readonly SideChatThread[] | undefined,
	timings: BreakTimings,
	enabled: boolean,
	now: number,
): BreakState {
	const folded = foldBreakState(messages, sideChats, timings);
	const { activityEnd } = folded;
	let { window, latest, skipsInRow, nextOpenAtMs, oneMoreSkip } = folded;
	const firstOpenMs = timings.intervalMs - timings.leadMs;

	if (activityEnd !== null && now - activityEnd >= timings.resetMs) {
		window = null;
		skipsInRow = 0;
		oneMoreSkip = false;
		nextOpenAtMs = firstOpenMs;
		if (latest && (latest as BreakSuggestion).outcome === "pending") {
			latest = { ...(latest as BreakSuggestion), outcome: "skipped" };
		}
	}

	const contextStart = Math.max(keptIndex(messages, "lesson-record"), keptIndex(messages, "compaction"));
	const open = window as { id: string; openedAtMs: number; escalated: boolean; noteIdx: number; answeredSince: boolean } | null;
	return {
		window: open
			? { id: open.id, openedAtMs: open.openedAtMs, escalated: open.escalated, noteInContext: open.noteIdx >= contextStart, answeredSince: open.answeredSince }
			: null,
		latest,
		skipsInRow,
		nextOpenAtMs: enabled ? nextOpenAtMs : null,
		oneMoreSkip,
	};
}

const suggestionStates = new ImmutableReadCache<ReadonlyMap<number, BreakSuggestion>>();
const DIVIDER_TIMINGS = breakTimings(BREAK_DEFAULTS);

/** For each ok suggest_break result (by index), the suggestion as breakState
 *  reads it just before the next ok suggestion, from one replay. */
export function breakSuggestionStates(messages: readonly LhMessage[]): ReadonlyMap<number, BreakSuggestion> {
	return suggestionStates.read(messages, undefined, () => {
		const okAt: number[] = [];
		messages.forEach((m, i) => {
			if (m.role === "toolResult" && m.toolName === "suggest_break" && !m.isError && (m.details as { ok?: boolean } | null)?.ok !== false) okAt.push(i);
		});
		const states = new Map<number, BreakSuggestion>();
		if (okAt.length === 0) return states;
		let k = 0;
		foldBreakState(messages, undefined, DIVIDER_TIMINGS, (index, latest) => {
			const end = k + 1 < okAt.length ? okAt[k + 1]! : messages.length;
			if (index === end - 1) {
				if (latest) states.set(okAt[k]!, latest);
				k++;
			}
		});
		return states;
	});
}

/** An offer still open when the learner is away shows as skipped. */
export function dividerState(
	state: "offered" | "taken" | "skipped" | "ended",
	away: boolean,
): "offered" | "taken" | "skipped" | "ended" {
	return state === "offered" && away ? "skipped" : state;
}

/** The break offer the dock shows in place of the composer (plan 023): the
 *  newest marker while it is still offered, the clock does not count it as
 *  away, and no turn is running. */
export function openBreakOffer<T extends { state: "offered" | "taken" | "skipped" | "ended" }>(
	newest: T | undefined,
	away: boolean,
	busy: boolean,
): T | undefined {
	return newest && dividerState(newest.state, away) === "offered" && !busy ? newest : undefined;
}

/** Index of the newest `customType` marker's first kept message (0 when none). */
function keptIndex(messages: readonly LhMessage[], customType: "lesson-record" | "compaction"): number {
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i]!;
		if (m.role !== "custom" || m.customType !== customType) continue;
		const keptId = (m.details as { firstKeptMessageId?: string } | null)?.firstKeptMessageId;
		return Math.max(0, messages.findIndex((x) => x.id === keptId));
	}
	return 0;
}

/** Whether the newest message is the answer to the one more question (an
 *  answer, plugin question answer, problem submission or thinking), not text. */
function answersOneMoreQuestion(messages: readonly LhMessage[]): boolean {
	const last = messages[messages.length - 1];
	if (!last || last.role === "user") return false;
	if (last.role === "custom") return last.customType === "practice-thinking" || last.customType === "plugin-problem-submission";
	return last.role === "toolResult" && inputCausesOf(messages)[messages.length - 1] === "learner";
}

export function breakNotesFor(
	messages: readonly LhMessage[],
	sideChats: readonly SideChatThread[] | undefined,
	timings: BreakTimings,
	enabled: boolean,
	now: number,
): LhMarkerMessage[] {
	const clock = learningClock(messages, sideChats, timings, now);
	const state = breakState(messages, sideChats, timings, enabled, now);
	const notes: LhMarkerMessage[] = [];
	if (clock.awayMs !== null && state.latest?.outcome !== "taken") {
		notes.push(newBreakNoteMessage("away", awayNoteText(clock.awayMs), undefined, now));
	}
	if (!enabled) return notes;
	if (
		(!state.oneMoreSkip || answersOneMoreQuestion(messages)) &&
		hasProbeDone(messages) &&
		state.window === null &&
		state.latest?.outcome !== "pending" &&
		state.latest?.outcome !== "taken" &&
		state.nextOpenAtMs !== null &&
		clock.learningMs >= state.nextOpenAtMs
	) {
		notes.push(newBreakNoteMessage("window", windowNoteText(timings), undefined, now));
	}
	if (state.window) {
		if (!state.window.noteInContext) {
			notes.push(newBreakNoteMessage("window", windowNoteText(timings), state.window.id, now));
		}
		if (!state.window.escalated && state.window.answeredSince) {
			notes.push(newBreakNoteMessage("escalation", ESCALATION_NOTE_TEXT, state.window.id, now));
		}
	}
	return notes;
}

export function breakCountdown(
	takenAt: number,
	lengthMinutes: number,
	now: number,
): { label: string; over: boolean; progress: number } {
	const totalMs = lengthMinutes * MINUTE_MS;
	const elapsed = Math.max(0, now - takenAt);
	const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
	const overMs = elapsed - totalMs;
	const over = overMs >= 1000;
	return {
		label: over ? `+${clock(Math.floor(overMs / 1000))}` : clock(Math.max(0, Math.ceil((totalMs - elapsed) / 1000))),
		over,
		progress: totalMs > 0 ? Math.min(1, elapsed / totalMs) : 1,
	};
}

export function learningMinutes(clock: LearningClock): number {
	return clock.awayMs !== null ? 0 : Math.floor(clock.learningMs / MINUTE_MS);
}

export type BreakPrepStatus = "preparing" | "ready" | "failed";

export interface BreakPrepFacts {
	turnRunning: boolean;
	compactionRunning: boolean;
	jobsRunning: boolean;
	wakePending: boolean;
}

/** A teacher reply (not an error or abort) was written after that break's `break-taken` marker. */
export function returnTurnWritten(messages: readonly LhMessage[], toolCallId: string): boolean {
	const takenIdx = messages.findIndex((m) => m.role === "custom" && m.customType === "break-taken" && (m.details as { toolCallId?: unknown } | null)?.toolCallId === toolCallId);
	if (takenIdx === -1) return false;
	return messages.slice(takenIdx + 1).some((m) => m.role === "assistant" && m.stopReason !== "error" && m.stopReason !== "aborted");
}

export function breakPrepStatus(messages: readonly LhMessage[], toolCallId: string, facts: BreakPrepFacts): BreakPrepStatus {
	if (facts.turnRunning || facts.compactionRunning || facts.jobsRunning || facts.wakePending) return "preparing";
	return returnTurnWritten(messages, toolCallId) ? "ready" : "failed";
}
