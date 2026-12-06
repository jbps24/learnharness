/**
 * THE CLOCK-RESET ROUTE (plan 045 part 1): appends a `clock-reset` marker to a
 * teaching chat's transcript. The marker restarts the learning clock and the
 * break schedule. Allowed while a turn runs: persistTurn re-reads the record.
 */
import { emit, newClockResetMessage } from "@/src/core";
import { getChat, stores } from "@/src/server";

export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
	const { id } = await ctx.params;
	const chat = getChat(id);
	if (!chat) return Response.json({ error: "Unknown chat" }, { status: 404 });
	if (chat.kind === "practice") return Response.json({ error: "Practice chats have no learning clock." }, { status: 400 });
	stores.chatStore.saveMessages(id, [...chat.messages, newClockResetMessage(Date.now())]);
	emit("record-changed", { chatId: id });
	return Response.json({ ok: true });
}
