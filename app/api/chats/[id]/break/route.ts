/**
 * THE BREAK ROUTE (plan 002 part 4, plan 027 part 1): Skip on an open break
 * offer is a silent append — no turn, no agent, no tokens. Take runs the
 * `break-take` input: the marker plus the return note, and the teacher's
 * return turn starts in the background. Skip of a one-more-question offer
 * (plan 011) runs `break-skip-one-more` the same way.
 *
 * Continue closes a taken break. When the return turn has written its reply
 * (or is still running) it is a silent `break-ended` append; otherwise it runs
 * the `break-continue` input, which composes the teacher turn.
 *
 * Guards: 404 unknown chat, 409 while a turn runs (not for Continue), 400
 * unless the latest suggestion is pending (taken, for Continue) with that toolCallId.
 */
import { assertPluginQuestionInputAllowed, breakState, breakTimings, ChatInputError, emit, isOneMoreQuestionOffer, newBreakEndedMessage, newBreakSkippedMessage } from "@/src/core";
import { effectiveSettings, getChat, handleChatInput, isTurnRunning, stores } from "@/src/server";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
	const { id } = await ctx.params;
	if (!getChat(id)) return Response.json({ error: "Unknown chat" }, { status: 404 });

	const body = (await req.json().catch(() => null)) as { input?: { type?: unknown; toolCallId?: unknown } | null } | null;
	const input = body?.input;
	if (!input || (input.type !== "take" && input.type !== "skip" && input.type !== "continue") || typeof input.toolCallId !== "string" || !input.toolCallId) {
		return Response.json({ error: "input must be { type: \"take\" | \"skip\" | \"continue\", toolCallId }" }, { status: 400 });
	}

	// Continue is allowed while the return turn runs.
	if (input.type !== "continue" && isTurnRunning(id)) return Response.json({ error: "A turn is running." }, { status: 409 });

	// Validate against current truth after the body await.
	const chat = getChat(id);
	if (!chat) return Response.json({ error: "Unknown chat" }, { status: 404 });
	// Take mounts the full-screen break; Continue is refused while a plugin
	// question is open, so entering the break then would trap the learner.
	try {
		assertPluginQuestionInputAllowed(chat.messages, input);
	} catch (err) {
		if (err instanceof ChatInputError) return Response.json({ error: err.message }, { status: 400 });
		throw err;
	}
	const { breaks } = effectiveSettings();
	const now = Date.now();
	const latest = breakState(chat.messages, chat.sideChats, breakTimings(breaks), breaks.enabled, now).latest;

	if (input.type === "continue") {
		if (!latest || latest.outcome !== "taken" || latest.toolCallId !== input.toolCallId || latest.takenAt === undefined) {
			return Response.json({ error: "No break is running." }, { status: 400 });
		}
		const takenIdx = chat.messages.findIndex((m) => m.role === "custom" && m.customType === "break-taken" && (m.details as { toolCallId?: unknown } | null)?.toolCallId === input.toolCallId);
		const replied = chat.messages.slice(takenIdx + 1).some((m) => m.role === "assistant" && m.stopReason !== "error" && m.stopReason !== "aborted");
		if (replied || isTurnRunning(id)) {
			stores.chatStore.saveMessages(id, [...chat.messages, newBreakEndedMessage(input.toolCallId, now - latest.takenAt, "", now)]);
			emit("record-changed", { chatId: id });
			return Response.json({ ok: true });
		}
		const res = await handleChatInput(id, { type: "break-continue", toolCallId: input.toolCallId });
		if (!res.ok) return res;
		void res.arrayBuffer().catch(() => undefined);
		return Response.json({ ok: true });
	}

	if (!latest || latest.outcome !== "pending" || latest.toolCallId !== input.toolCallId) {
		return Response.json({ error: "No break offer is open." }, { status: 400 });
	}

	// Take starts the return turn; Skip of a one-more-question offer composes a teacher turn too.
	if (input.type === "take" || isOneMoreQuestionOffer(chat.messages, input.toolCallId)) {
		const res = await handleChatInput(id, { type: input.type === "take" ? "break-take" : "break-skip-one-more", toolCallId: input.toolCallId });
		if (!res.ok) return res;
		// Nobody else reads the stream; drain it so the turn finishes and persists.
		void res.arrayBuffer().catch(() => undefined);
		return Response.json({ ok: true });
	}

	stores.chatStore.saveMessages(id, [...chat.messages, newBreakSkippedMessage(input.toolCallId, now)]);
	emit("record-changed", { chatId: id });
	return Response.json({ ok: true });
}
