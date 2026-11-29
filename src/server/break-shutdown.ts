/**
 * Quitting ends a running break (plan 027 part 2). `endRunningBreaks` appends
 * a `break-ended` marker to every teaching chat whose latest break is still
 * `taken`, so reopening the app shows the lesson, not the break screen. The
 * marker's content is the quit note when no teacher reply followed the take
 * (it rides the learner's next input), else "".
 */
import { breakState, breakTimings } from "../core/breaks.ts";
import { emit } from "../core/events.ts";
import { newBreakEndedMessage } from "../core/native-messages.ts";
import { effectiveSettings, stores } from "./stores.ts";

export const QUIT_NOTE_TEXT =
	"[Session note] The learner closed the app during a break and is back now. Re-orient them in one line (where we are, what's next), then continue teaching.";

export function endRunningBreaks(now: number): void {
	const { breaks } = effectiveSettings();
	const timings = breakTimings(breaks);
	for (const summary of stores.chatStore.listChats()) {
		try {
			if (summary.kind === "practice") continue;
			const chat = stores.chatStore.getChat(summary.id);
			if (!chat) continue;
			const latest = breakState(chat.messages, chat.sideChats, timings, true, now).latest;
			if (!latest || latest.outcome !== "taken" || latest.takenAt === undefined) continue;
			const takenIdx = chat.messages.findIndex(
				(m) => m.role === "custom" && m.customType === "break-taken" && (m.details as { toolCallId?: unknown } | null)?.toolCallId === latest.toolCallId,
			);
			const replied = chat.messages.slice(takenIdx + 1).some((m) => m.role === "assistant" && m.stopReason !== "error" && m.stopReason !== "aborted");
			const ended = newBreakEndedMessage(latest.toolCallId, now - latest.takenAt, replied ? "" : QUIT_NOTE_TEXT, now);
			stores.chatStore.saveMessages(chat.id, [...chat.messages, ended]);
			emit("record-changed", { chatId: chat.id });
		} catch (err) {
			console.error("[break-shutdown] Could not end the break of chat", summary.id, err);
		}
	}
}
