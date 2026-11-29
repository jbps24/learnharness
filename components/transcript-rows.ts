import type { LhMessage, LhViewMessage, TurnUsage } from "@/src/core";

export function isSubagentSteer(message: LhViewMessage): boolean {
	return (message.metadata as { subagentResult?: unknown } | undefined)?.subagentResult != null;
}

/** Keep the latest learner turn and any live tail fully laid out. Background
 * deliveries and aborts carry teacher-facing text, not a new learner turn. */
export function newestLearnerTurnFrom(messages: readonly LhViewMessage[]): number {
	return messages.findLastIndex((message) => message.role === "user" && !isSubagentSteer(message)
		&& message.parts.some((part) => part.type === "text" || part.type === "image"));
}

export function newestAnswerStartId(messages: readonly LhMessage[], turns: readonly TurnUsage[]): string | undefined {
	const assistantIds = new Set(messages.filter((message) => message.role === "assistant").map((message) => message.id));
	return turns.findLast((turn) => assistantIds.has(turn.messageId))?.messageId;
}
