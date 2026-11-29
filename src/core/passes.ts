import { newMessageId, type LhMarkerMessage, type LhMessage } from "./native-messages.ts";
import type { QuestionAnswerData } from "./question-core.ts";

export type PassKind = "overview" | "detail";

export function newPassStartMessage(pass: PassKind, now: number = Date.now()): LhMarkerMessage {
	return {
		id: newMessageId(),
		role: "custom",
		customType: "pass-start",
		content: `[Session note] The ${pass} pass starts now, at the first node of unit 1.`,
		display: true,
		details: { pass },
		timestamp: now,
	};
}

/** The learner kept going in the overview pass instead of starting the detail pass. UI-only. */
export function newPassStayMessage(toolCallId: string, now: number = Date.now()): LhMarkerMessage {
	return {
		id: newMessageId(),
		role: "custom",
		customType: "pass-stayed",
		content: "",
		display: true,
		details: { toolCallId },
		timestamp: now,
	};
}

const lastPassStartIndex = (messages: readonly LhMessage[]): number =>
	messages.findLastIndex((m) => m.role === "custom" && m.customType === "pass-start");

export function currentPass(messages: readonly LhMessage[]): PassKind | null {
	const i = lastPassStartIndex(messages);
	if (i < 0) return null;
	return ((messages[i] as LhMarkerMessage).details as { pass?: unknown } | undefined)?.pass === "detail" ? "detail" : "overview";
}

/** The messages after the newest pass-start, or all of them when there is none. */
export function currentPassMessages(messages: readonly LhMessage[]): readonly LhMessage[] {
	return messages.slice(lastPassStartIndex(messages) + 1);
}

/** The newest ok start_detail_pass call that no later pass-start/pass-stayed has answered. */
export function passOfferState(messages: readonly LhMessage[]): { toolCallId: string } | null {
	const calls = new Map<string, { aborted: boolean }>();
	let offer: { toolCallId: string } | null = null;
	for (const m of messages) {
		if (m.role === "custom") {
			if (m.customType === "pass-start" || m.customType === "pass-stayed") offer = null;
			continue;
		}
		if (m.role === "assistant") {
			const aborted = m.stopReason === "aborted" || m.stopReason === "error";
			for (const block of m.content) {
				if (block.type === "toolCall" && block.name === "start_detail_pass") calls.set(block.id, { aborted });
			}
			continue;
		}
		if (m.role !== "toolResult" || m.toolName !== "start_detail_pass" || m.isError) continue;
		if ((m.details as { ok?: unknown } | undefined)?.ok !== true) continue;
		const call = calls.get(m.toolCallId);
		if (call && !call.aborted) offer = { toolCallId: m.toolCallId };
	}
	return offer;
}

/** Nodes whose check in the newest overview pass was wrong, not known or skipped; explain answers never count. */
export function overviewMisses(messages: readonly LhMessage[]): Set<string> {
	const misses = new Set<string>();
	let start = -1;
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i]!;
		if (m.role === "custom" && m.customType === "pass-start" && (m.details as { pass?: unknown } | undefined)?.pass === "overview") {
			start = i;
			break;
		}
	}
	if (start < 0) return misses;
	const nodeOf = new Map<string, string>();
	for (let i = start + 1; i < messages.length; i++) {
		const m = messages[i]!;
		if (m.role === "custom" && m.customType === "pass-start") break;
		if (m.role === "assistant") {
			for (const block of m.content) {
				if (block.type !== "toolCall" || block.name !== "quiz") continue;
				const nodeId = (block.arguments as { nodeId?: unknown } | undefined)?.nodeId;
				if (typeof nodeId === "string") nodeOf.set(block.id, nodeId);
			}
		} else if (m.role === "toolResult" && m.toolName === "quiz") {
			const nodeId = nodeOf.get(m.toolCallId);
			const d = m.details as Partial<QuestionAnswerData> | undefined;
			if (!nodeId || !d || d.kind !== "quiz") continue;
			if (d.correct === false || d.dontKnow === true || d.dismissed === true) misses.add(nodeId);
		}
	}
	return misses;
}
