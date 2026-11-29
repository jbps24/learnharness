import { breakPrepStatus, breakState, breakTimings, type BreakPrepStatus } from "../core/breaks.ts";
import { compactionInFlight } from "./compaction.ts";
import { listJobs, wakePending } from "./jobs.ts";
import { effectiveSettings, stores } from "./stores.ts";
import { isTurnRunning } from "./turn-liveness.ts";

/** Whether the lesson is still being prepared during a taken break; the server
 *  decides, the break screen only shows it. `undefined` unless the chat's
 *  latest break is taken. */
export function breakPrep(chatId: string): BreakPrepStatus | undefined {
	const chat = stores.chatStore.getChat(chatId);
	if (!chat) return undefined;
	const { breaks } = effectiveSettings();
	const latest = breakState(chat.messages, chat.sideChats, breakTimings(breaks), breaks.enabled, Date.now()).latest;
	if (latest?.outcome !== "taken") return undefined;
	return breakPrepStatus(chat.messages, latest.toolCallId, {
		turnRunning: isTurnRunning(chatId),
		compactionRunning: compactionInFlight(chatId),
		jobsRunning: listJobs(chatId).some((j) => j.status === "running"),
		wakePending: wakePending(chatId),
	});
}
