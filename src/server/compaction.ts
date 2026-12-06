/**
 * THE COMPACTION SERVICE (owner round 14, 2026-10-05): the trigger
 * plumbing around core/compaction's pure cuts and markers.
 *
 * TOPOLOGY (why this is simple): question and problem poses TERMINATE
 * their runs, so the "user is thinking" pause is always a BETWEEN-RUNS
 * window. Compaction therefore never touches a live run:
 *
 *   - SETTLE KICK — a turn settles (onFinish, after persist) and the
 *     projected context is over threshold: the summary starts NOW, in
 *     the background, while the learner reads/answers — usually done
 *     long before the next input arrives.
 *   - TURN-START GATE — every turn (client POST or wake) awaits any
 *     in-flight compaction for its chat BEFORE appends or beginTurn;
 *     if the record is STILL over threshold (cold sessions, kicks that
 *     lost their engine), compaction runs synchronously inside the
 *     request. Structurally gated: nothing model-facing for the chat
 *     interleaves with a running compaction (owner ruling — minimal
 *     surface for anything to go wrong).
 *   - OVERFLOW RECOVERY — a run that dies on context length needs no
 *     special path: the next turn's gate compacts and the fresh run
 *     starts small.
 *
 * The summary is written by the session's OWN conversation model (owner
 * ruling) via the zero-tool one-shot sub-agent seam; its usage lands in
 * the chat's append-only turns log (the money channel) keyed by the
 * marker's id.
 */

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { chatStore } from "../store/chats.ts";
import { condenseLessonRecordPlan } from "../core/lesson-record.ts";
import { newCompactionSkippedMessage } from "../core/native-messages.ts";
import { AGY_COMPACT_AT_BYTES, AGY_MAX_INPUT_BYTES, AGY_MIN_TURN_ROOM_BYTES, agyFixedBytes, agyKeepRecentBytes, agyMessageBytes, antigravityRequestBytes, projectedAntigravityRequestBytes } from "../agent/antigravity/request.ts";
import { agyResumableLink } from "../agent/antigravity/link.ts";
import { ANTIGRAVITY_PROVIDER } from "../core/contracts/antigravity.ts";
import type { Tool, Usage } from "@earendil-works/pi-ai";
import {
	activeCompactionOf,
	buildCompactionPrompt,
	compactionCutIndex,
	compactionCutPoints,
	COMPACTION_RESERVE_TOKENS,
	estimateContextTokens,
	estimateTokens,
	newCompactionMarker,
	planTreeToText,
	serializeForSummary,
	toLlmMessages,
	type CompactionDetails,
	type ChatRecord,
	type LhMessage,
	type LhMarkerMessage,
} from "../core/index.ts";
import { emit } from "../core/events.ts";
import { courseNotesFor } from "../core/course-notes.ts";
import { newestLessonRecord, passCutDue, recapCutDue, unitCutDue } from "../core/units.ts";
import type { ChatStore } from "../core/ports.ts";
import type { PiEngine } from "../agent/models.ts";
import { runSubagent } from "../agent/subagents/pi-run.ts";
import { isTurnRunning } from "./turn-liveness.ts";
import { runUnitCut } from "./unit-cut.ts";

/** The summarizer's system prompt — server-owned operational framing,
 *  not model-facing doctrine (buildCompactionPrompt carries the shape). */
const SUMMARIZER_SYSTEM_PROMPT =
	"You are the session-compaction summarizer for a tutoring agent. You receive the transcript span to summarize and write exactly the summary the instructions demand — nothing else, no preamble, no meta-commentary.";

/** The one-shot summary call: zero tools, one turn, text out. The engine
 *  is the chat's own conversation engine (owner ruling: the session's
 *  model writes its own summary). Injectable for tests. */
export type Summarizer = (prompt: string, engine: PiEngine) => Promise<{ summary: string; usage: Usage }>;

/** The production summarizer over the sub-agent seam. */
export async function subagentSummarizer(prompt: string, engine: PiEngine): Promise<{ summary: string; usage: Usage }> {
	let usage: Usage = {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
	const { text, newMessages } = await runSubagent([], {
		// The engine override is always present (the chat's own conversation
		// engine — owner ruling), so the role label never resolves an
		// engine; "researcher" is the least-wrong existing ModelRole label
		// for a one-shot text job (the cast documents the dead path).
		role: "researcher" as never,
		prompt,
		engine,
		systemPrompt: SUMMARIZER_SYSTEM_PROMPT,
		// Operational work for the foreground conversation, not a worker task.
		bypassWorkerRequestAdmission: true,
		onUsage: (u) => {
			usage = u;
		},
	});
	// A provider-declared incomplete response is not a usable checkpoint,
	// even when it contains nonempty text. Match Pi's compaction failure
	// semantics: leave the existing history and prior summary untouched.
	if (newMessages.some((message) => message.role === "assistant" && message.stopReason === "length")) {
		throw new Error("Compaction summary hit the output limit and is incomplete");
	}
	return { summary: text, usage };
}

/** Everything the service needs from its host (chat-handler wires the
 *  production versions; tests inject). */
export interface CompactionDeps {
	/** Eligibility only for NEW runs; structural waits still apply. */
	canStart?: () => boolean;
	chatStore: ChatStore;
	/** The chat's conversation engine — also the summarizer's. */
	engine: PiEngine;
	/** provider:id of the engine (usage + marker provenance). */
	modelId: string;
	/** The session kind (summarizer wording: tutor vs practice). */
	kind: "teach" | "practice" | "probe";
	/** The effective trigger threshold, RESOLVED by the caller:
	 *  min(settings threshold, contextWindow − reserve) — the owner's
	 *  effective-trigger ruling. The catalog window lookup is the
	 *  caller's (chat-handler has the model id at hand). */
	thresholdTokens: number;
	/** Opt-in reasoning accounting; absent/false uses the original heuristic. */
	includeReasoning?: boolean;
	/** The composed system prompt's token estimate (chars/4) — the
	 *  projection the provider actually receives starts with it. */
	systemPromptTokens: number;
	/** A provider byte cap the token trigger cannot see (Antigravity): true
	 * when the projected request is too large. Compacts like the token trigger. */
	requestOverLimit?: (messages: readonly LhMessage[]) => boolean;
	/** A provider byte cap on the SUMMARY request itself (Antigravity). When
	 * the span's summary prompt would not fit, the span is summarized in
	 * chained chunks: the oldest part that fits first, the rest after it. */
	summaryRequestFits?: (prompt: string) => boolean;
	/** A provider byte cap also sizes the kept tail (Antigravity): the cut
	 * keeps `budget` worth of recent messages measured by `size`, instead of
	 * KEEP_RECENT_TOKENS, so the compacted request lands under the trigger. */
	keptTail?: (messages: readonly LhMessage[], record?: ChatRecord) => { budget: number; size?: (message: LhMessage) => number; noGain?: boolean } | undefined;
	/** Trigger against a prospective request without recording/summarizing
	 * its new cargo. The cut and summary still use only saved history. */
	projectMessages?: (record: ChatRecord) => readonly LhMessage[];
	/** Injectable summarizer (tests); default = the sub-agent one-shot. */
	summarize?: Summarizer;
}

// ─── the registry (module-global on globalThis, jobs.ts's pattern) ─────────

interface CompactionState {
	inFlight: Map<string, Promise<void>>;
	/** The 1-based unit a running unit cut is summarizing, per chat. */
	units: Map<string, number>;
}
const g = globalThis as typeof globalThis & { __lhCompaction?: CompactionState };
function state(): CompactionState {
	const s = (g.__lhCompaction ??= { inFlight: new Map(), units: new Map() });
	return (s.units ??= new Map()), s;
}

/** The unit number while a unit cut runs for this chat (plan 001 part 8),
 *  undefined for an ordinary compaction or none. */
export function runningUnit(chatId: string): number | undefined {
	return state().units.get(chatId);
}

/** Unit-cut bookkeeping: set when the summary starts, cleared (undefined) at its end. */
export function setRunningUnit(chatId: string, unit: number | undefined): void {
	if (unit === undefined) state().units.delete(chatId);
	else state().units.set(chatId, unit);
}

/** Is a compaction running for this chat? (The client status event's
 *  server-side twin — tests and the SSE emitter read it.) */
export function compactionInFlight(chatId: string): boolean {
	return state().inFlight.has(chatId);
}

/** Await any in-flight compaction for the chat — the structural gate
 *  every model interaction for the chat passes through. */
export async function awaitCompaction(chatId: string): Promise<void> {
	const running = state().inFlight.get(chatId);
	if (running) await running;
}

// ─── the effective threshold (owner ruling: min(setting, window − reserve)) ─

/** Resolve the effective trigger. Unknown window → the setting alone
 *  (honest: no fake window — the catalog-index precedent). */
export function effectiveThresholdTokens(settingTokens: number | undefined, contextWindowTokens: number | undefined): number {
	const setting = settingTokens ?? 150_000;
	if (contextWindowTokens === undefined) return setting;
	return Math.min(setting, Math.max(contextWindowTokens - COMPACTION_RESERVE_TOKENS, 1));
}

/** Antigravity's byte trigger: agy cuts requests past 192,000 bytes from the
 * end, which happens near ~71k tokens of lesson text — far below the token
 * trigger. Other providers have no byte cap (undefined). Content the CLI
 * cannot take never throws here; the stream reports it on the real request. */
export interface AgyResumeCheck {
	chatId: string;
	model: string;
	tools?: readonly Tool[];
	/** At a turn gate the stream resumes only when a message follows the stored
	 * reply; the post-turn kick has no next input yet and leaves this off. */
	needsNewMessage?: boolean;
}

/** Is the agy conversation resumable for the coming turn (plan 022 part 4)? Then
 * only the new messages go out and the model window rules, not the byte cap. Tools
 * the gate cannot compute count as a full replay, the safe default. */
function agyResumable(messages: readonly LhMessage[], instructions: string, resume?: AgyResumeCheck): boolean {
	if (!resume?.tools) return false;
	try {
		const llm = toLlmMessages(messages as readonly AgentMessage[]);
		const link = agyResumableLink(resume.chatId, resume.model, instructions, resume.tools, llm);
		if (!link) return false;
		return !resume.needsNewMessage || link.messageCount! + 1 < llm.filter((m) => m.role !== "system").length;
	} catch {
		return false;
	}
}

export function antigravityRequestTrigger(provider: string, instructions: string, resume?: AgyResumeCheck): CompactionDeps["requestOverLimit"] {
	if (provider !== ANTIGRAVITY_PROVIDER) return undefined;
	return (messages) => {
		if (agyResumable(messages, instructions, resume)) return false;
		try {
			return projectedAntigravityRequestBytes(toLlmMessages(messages as readonly AgentMessage[]), instructions) > AGY_COMPACT_AT_BYTES;
		} catch {
			return false;
		}
	};
}

/** Antigravity's kept tail: sized in replay bytes against the byte trigger,
 * budgeting for a summary at least as large as the chat's prior one. */
export function antigravityKeptTail(provider: string, instructions: string, _resume?: AgyResumeCheck): CompactionDeps["keptTail"] {
	if (provider !== ANTIGRAVITY_PROVIDER) return undefined;
	return (messages, record) => {
		// Always sized in bytes, also while resumable.
		// (plan 035: a compaction ends the link, so the byte tail applies while resumable too.)
		const prior = activeCompactionOf(messages);
		const priorBytes = prior ? Buffer.byteLength(prior.content) : 0;
		// What a compaction cannot remove (plan 022 part 3): the condensed lesson
		// record and the course notes the compaction appends after its marker.
		const lessonRecord = newestLessonRecord(messages);
		const recordBytes = lessonRecord ? Buffer.byteLength(condenseLessonRecordPlan(lessonRecord.content)) : 0;
		const extra = recordBytes + dueNotesBytes(messages, record ?? recordOf(messages));
		const budget = agyKeepRecentBytes(instructions, priorBytes, extra);
		return { budget, size: agyMessageBytes, noGain: AGY_COMPACT_AT_BYTES - agyFixedBytes(instructions, priorBytes, extra) < AGY_MIN_TURN_ROOM_BYTES };
	};
}

const NOTE_TYPES = new Set(["course-files", "course-method", "course-update", "exam-pattern", "reference"]);

/** The bytes of the course notes a compaction would append: all of them, as the
 * cut drops the earlier ones. A practice chat or one without a plan has none. */
function dueNotesBytes(messages: readonly LhMessage[], record: ChatRecord | null): number {
	if (!record?.tree || record.kind === "practice") return 0;
	const bare = messages.filter((m) => m.role !== "custom" || !NOTE_TYPES.has(m.customType));
	return courseNotesFor(bare, record.tree, record.courseMaterial).reduce((sum, note) => sum + Buffer.byteLength(note.content), 0);
}

/** The chat a message list belongs to, for a caller that passed no record. */
function recordOf(messages: readonly LhMessage[]): ChatRecord | null {
	const first = (messages[0] as { id?: string } | undefined)?.id;
	if (!first) return null;
	for (const { id } of chatStore.listChats()) {
		const record = chatStore.getChat(id);
		if (record?.messages[0]?.id === first) return record;
	}
	return null;
}

/** Antigravity's cap on the summary request itself: the summarizer sends its
 * system prompt, no tools and the prompt as one user message (runSubagent). */
export function antigravitySummaryFit(provider: string): (((prompt: string) => boolean) & { systemPrompt: string }) | undefined {
	if (provider !== ANTIGRAVITY_PROVIDER) return undefined;
	const fits = (prompt: string) => antigravityRequestBytes([{ role: "user", content: prompt, timestamp: 0 }], SUMMARIZER_SYSTEM_PROMPT) <= AGY_MAX_INPUT_BYTES;
	return Object.assign(fits, { systemPrompt: SUMMARIZER_SYSTEM_PROMPT });
}

// ─── the estimate over the ACTIVE projection ────────────────────────────────

/** The projected context estimate: what the next LLM call would carry.
 *  THE TRIGGER LAW (pi's, verified 2026-10-05): anchor on the last
 *  assistant message's provider-reported usage — it already counted
 *  the system prompt, tool declarations, and the provider's own
 *  tokenizer — and chars/4-estimate ONLY messages appended after it.
 *  estimateContextTokens refuses anchors that predate a compaction
 *  marker (that usage described context the next request will NOT
 *  carry), so the fallback path runs the plain heuristic over the
 *  CUT-HONORED projection (never the dropped span) plus the additive
 *  prompt term the anchor would have covered. Supplying a model opts into
 *  reasoning-aware estimates; the service supplies it only when enabled. */
export function projectedContextTokens(messages: readonly LhMessage[], systemPromptTokens: number, model?: PiEngine["model"]): number {
	const est = estimateContextTokens(messages, model);
	if (est.lastUsageIndex !== null) return est.tokens;
	return estimateTokens(toLlmMessages(messages as readonly AgentMessage[]) as unknown as readonly LhMessage[], model) + systemPromptTokens;
}

// ─── the compaction run ─────────────────────────────────────────────────────

/** Run one compaction for the chat (the registry mutex is HELD by the
 *  caller — ensureCompacted). A summary request too large for the provider
 *  is split into chained passes; each partial pass advances the kept
 *  boundary, so the loop ends. Never throws upward past the registry cleanup. */
async function compact(deps: CompactionDeps, chatId: string, thresholdFactor = 1): Promise<void> {
	while ((await compactPass(deps, chatId, thresholdFactor)) === "partial") { /* chain the next chunk */ }
}

/** What the registry runs: the unit cut if due (any outcome), then the
 *  compaction passes — each pass re-checks the threshold itself, so a failed
 *  cut falls back to compaction inside the old unit. */
async function maintain(deps: CompactionDeps, chatId: string, thresholdFactor = 1): Promise<void> {
	await runUnitCut(deps, chatId);
	await compact(deps, chatId, thresholdFactor);
}

function unitCutDueFor(record: ChatRecord): boolean {
	return record.tree ? unitCutDue(record.tree, record.messages) || recapCutDue(record.tree, record.messages) || passCutDue(record.messages) : false;
}

/** One summary + marker. Reads the record fresh, cuts, summarizes, inserts
 *  the marker after the summarized messages, records usage, notifies.
 *  "partial" means only the oldest chunk of the span fit one request. */
async function compactPass(deps: CompactionDeps, chatId: string, thresholdFactor = 1): Promise<"done" | "partial"> {
	// The actual start seam, shared by preflight, background, and manual
	// callers. An earlier request check is insufficient: a competing answer
	// may claim ownership while ensureCompacted awaits the structural gate.
	// There is no await between this check and starting the summary; an
	// already-running compaction is still awaited by every preflight.
	if (isTurnRunning(chatId)) return "done";
	const record = deps.chatStore.getChat(chatId);
	if (!record) return "done";
	const messages = record.messages;
	const model = deps.includeReasoning ? deps.engine.model : undefined;
	const projected = deps.projectMessages?.(record) ?? messages;
	const tokensBefore = projectedContextTokens(projected, deps.systemPromptTokens, model);
	if (tokensBefore <= deps.thresholdTokens * thresholdFactor && !deps.requestOverLimit?.(projected)) return "done"; // settled beneath while we waited

	const tail = deps.keptTail?.(messages, record);
	if (tail?.noGain) {
		// Plan 022 part 3: compacting would leave less than one turn's room. Send as
		// is and say so once per span (since the newest lesson record or summary).
		let spanStartIndex = -1;
		messages.forEach((m, i) => {
			if (m.role === "custom" && (m.customType === "lesson-record" || m.customType === "compaction")) spanStartIndex = i;
		});
		const told = messages.slice(spanStartIndex + 1).some((m) => m.role === "custom" && m.customType === "compaction-skipped");
		if (!told) {
			deps.chatStore.saveMessages(chatId, [...(deps.chatStore.getChat(chatId)?.messages ?? messages), newCompactionSkippedMessage()]);
			emit("record-changed", { chatId });
		}
		return "done";
	}
	const cut = compactionCutIndex(messages, tail?.budget, model, tail?.size);
	if (cut <= 0 || cut >= messages.length) return "done"; // no history can be dropped

	// The previous compaction's kept boundary (chained compactions
	// summarize the old summary + what rode after it).
	const previous = activeCompactionOf(messages);
	const prevKept = previous ? messages.findIndex((m) => m.id === previous.details.firstKeptMessageId) : -1;
	// ANTI-CHURN GUARD: when the cut cannot advance past the previous
	// kept boundary, the span is empty (or repeats it) — the kept tail
	// alone carries the projection and re-summarizing the same span
	// cannot shrink it. Reachable only when the threshold sits below
	// kept-tail + summary (a hand-edited record below the settings
	// floor); skipping keeps the loop honest instead of churning.
	if (previous && prevKept !== -1 && cut <= prevKept) {
		console.info(
			`[chat ${chatId}] compaction skipped — the kept tail alone exceeds the threshold (raise it or shrink the tail)`,
		);
		return "done";
	}

	// The span: from the PREVIOUS kept boundary through the cut.
	// Never across a unit cut: with a lesson record the span starts at its kept
	// message or the in-unit compaction's kept boundary, whichever is later.
	const lessonRecord = newestLessonRecord(messages);
	const recordKept = lessonRecord ? messages.findIndex((m) => m.id === lessonRecord.details.firstKeptMessageId) : -1;
	if (lessonRecord && cut <= recordKept) return "done"; // no cut candidate after the record
	let spanStart = Math.max(0, recordKept);
	let priorSummary: string | null = null;
	if (previous && prevKept > 0 && prevKept >= recordKept) {
		spanStart = prevKept;
		priorSummary = previous.content;
	}
	const planTreeText = lessonRecord ? null : planTreeToText(record.tree, messages);
	const promptFor = (end: number) => {
		const span = messages.slice(spanStart, end).filter((m) => m.role !== "custom" || m.customType !== "lesson-record");
		// The separately supplied prior summary replaces all summary markers
		// in this span. Without a resolved prior boundary, retain the existing
		// legacy fallback rather than silently discarding summary-only context.
		const summaryMessages = priorSummary
			? span.filter((m) => m.role !== "custom" || m.customType !== "compaction")
			: span;
		const spanText = serializeForSummary(summaryMessages);
		const fullSpan = priorSummary ? `[SYSTEM NOTE — prior compaction summary, still authoritative where not superseded]\n${priorSummary}\n\n${spanText}` : spanText;
		return buildCompactionPrompt({ spanText: fullSpan, planTreeText, kind: deps.kind, afterRecord: lessonRecord !== null });
	};

	// Too large for one summary request: keep more verbatim this pass (the
	// latest valid cut whose span fits); the next pass chains the rest.
	// A span that cannot be serialized fails this pass before anything runs.
	let keep = cut;
	let prompt: string;
	try {
		prompt = promptFor(cut);
		if (deps.summaryRequestFits && !deps.summaryRequestFits(prompt)) {
			const earlier = compactionCutPoints(messages, spanStart).filter((point) => point < cut).reverse();
			const fitting = earlier.find((point) => deps.summaryRequestFits!(promptFor(point)));
			if (fitting === undefined) {
				console.info(`[chat ${chatId}] compaction skipped — not even the oldest turn fits one summary request`);
				return "done";
			}
			keep = fitting;
			prompt = promptFor(fitting);
		}
	} catch (err) {
		console.error(`[chat ${chatId}] compaction failed:`, err);
		return "done";
	}

	emit("compaction-changed", { chatId, running: true });
	try {
		const summarize = deps.summarize ?? subagentSummarizer;
		const { summary, usage } = await summarize(prompt, deps.engine);
		const trimmed = summary.trim();
		if (!trimmed) return "done"; // an empty summary is a refusal artifact — leave the record honest

		const firstKept = messages[keep]!;
		const details: CompactionDetails = {
			firstKeptMessageId: firstKept.id,
			tokensBefore,
			model: deps.modelId,
			at: new Date().toISOString(),
		};
		const marker = newCompactionMarker(trimmed, details);
		// Re-read: the learner may skip or toggle while the summary runs.
		// The marker goes where the summarized chat ended, so the result
		// matches compacting first and acting after (#518).
		const current = deps.chatStore.getChat(chatId);
		if (!current) throw new Error(`Chat not found: ${chatId}`);
		const end = messages.length;
		const written = [...current.messages.slice(0, end), marker, ...current.messages.slice(end)];
			// Plan 022 part 1: the course notes due for the kept region ride right after the marker.
			const notes = current.tree && current.kind !== "practice" ? courseNotesFor(written, current.tree, current.courseMaterial) : [];
			deps.chatStore.saveMessages(chatId, [...written.slice(0, end + 1), ...notes, ...written.slice(end + 1)]);
		// The money channel: the summary is a real model call on the
		// session's own engine — its usage keys to the marker (provenance:
		// the transcript shows the compaction divider at the marker).
		deps.chatStore.appendTurnUsage(chatId, {
			id: crypto.randomUUID(),
			messageId: marker.id,
			at: details.at,
			model: deps.modelId,
			steps: [
				{
					inputTokens: usage.input,
					outputTokens: usage.output,
					cacheReadTokens: usage.cacheRead,
					cacheWriteTokens: usage.cacheWrite,
					cacheWrite1hTokens: usage.cacheWrite1h ?? 0,
					reasoningTokens: usage.reasoning ?? 0,
				},
			],
		});
		// Notify-then-fetch: the record gained the marker (the client's
		// dividers appear) and the status event ends the send gate.
		emit("record-changed", { chatId });
		return keep < cut ? "partial" : "done";
	} catch (err) {
		// A failed compaction leaves the record untouched — the next
		// turn-start gate retries (the same self-healing law as the
		// extraction trigger).
		console.error(`[chat ${chatId}] compaction failed:`, err);
	} finally {
		emit("compaction-changed", { chatId, running: false });
	}
	return "done";
}

/** During a taken break (the learner is away) compaction starts above this
 *  share of the threshold instead of above 100 % (plan 027 part 3). */
export const BREAK_COMPACTION_FACTOR = 0.7;

/**
 * The gate + trigger in one: await any in-flight compaction, then — if
 * the record is STILL over threshold — run one synchronously (the
 * caller's request waits; the owner's structural-gate ruling). Idempotent
 * under concurrency through the registry mutex.
 */
export async function ensureCompacted(deps: CompactionDeps, chatId: string, thresholdFactor = 1): Promise<void> {
	// Skipped under tests, the extraction-trigger precedent: scripted
	// chats are fixtures — the service itself is tested directly with an
	// injected summarizer.
	if (process.env.NODE_ENV === "test" && !deps.summarize) return;
	await awaitCompaction(chatId);
	// Another fresh preflight may have started a summary after our initial
	// structural check. Join it BEFORE any eligibility/threshold early exit:
	// those checks govern new runs, never permission to bypass a live one.
	const concurrent = state().inFlight.get(chatId);
	if (concurrent) {
		await concurrent;
		return;
	}
	if (deps.canStart?.() === false) return;
	const record = deps.chatStore.getChat(chatId);
	if (!record) return;
	const model = deps.includeReasoning ? deps.engine.model : undefined;
	const projected = deps.projectMessages?.(record) ?? record.messages;
	if (!unitCutDueFor(record) && projectedContextTokens(projected, deps.systemPromptTokens, model) <= deps.thresholdTokens * thresholdFactor && !deps.requestOverLimit?.(projected)) return;
	const admitted = state().inFlight.get(chatId);
	if (admitted) {
		await admitted;
		return;
	}
	const run = maintain(deps, chatId, thresholdFactor);
	state().inFlight.set(chatId, run);
	try {
		await run;
	} finally {
		if (state().inFlight.get(chatId) === run) state().inFlight.delete(chatId);
	}
}

/**
 * The settle kick (fire-and-forget): the turn settled, the learner is
 * about to read/answer — if the projection is over threshold, the
 * summary starts NOW and finishes inside the pause. Wired at
 * chat-handler's onFinish tail; engineless or over-threshold-nothing
 * are silent no-ops. The next turn's ensureCompacted gate picks up
 * whatever this leaves running.
 */
export function kickCompaction(buildDeps: () => CompactionDeps | null, chatId: string, thresholdFactor = 1): void {
	if (state().inFlight.has(chatId)) return;
	const deps = buildDeps();
	if (!deps || deps.canStart?.() === false) return;
	const record = deps.chatStore.getChat(chatId);
	if (!record) return;
	if (!unitCutDueFor(record) && projectedContextTokens(record.messages, deps.systemPromptTokens, deps.includeReasoning ? deps.engine.model : undefined) <= deps.thresholdTokens * thresholdFactor && !deps.requestOverLimit?.(record.messages)) return;
	const run = maintain(deps, chatId, thresholdFactor);
	state().inFlight.set(chatId, run);
	void run.finally(() => {
		if (state().inFlight.get(chatId) === run) state().inFlight.delete(chatId);
	});
}
