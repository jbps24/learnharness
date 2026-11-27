/**
 * THE PASS ROUTE (plan 024 part 4): starting a pass and staying in the
 * overview pass.
 *
 * `start-overview` marks the session overview-first and runs the
 * `pass-start` overview input; `start-detail` runs the detail one. Both
 * compose a teacher turn. `stay` is a silent `pass-stayed` append — no turn.
 *
 * Guards: 404 unknown chat, 409 while a turn runs, 400 on bad state.
 */
import { ChatInputError, emit, inputAppends, newPassStayMessage, passOfferState, type ChatInput } from "@/src/core";
import { getChat, handleChatInput, isTurnRunning, stores } from "@/src/server";

type PassRouteInput = { type?: unknown; toolCallId?: unknown };

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
	const { id } = await ctx.params;
	if (!getChat(id)) return Response.json({ error: "Unknown chat" }, { status: 404 });

	const body = (await req.json().catch(() => null)) as { input?: PassRouteInput | null } | null;
	const input = body?.input;
	const toolCallId = typeof input?.toolCallId === "string" && input.toolCallId ? input.toolCallId : undefined;
	const valid = input?.type === "start-overview" || ((input?.type === "start-detail" || input?.type === "stay") && toolCallId);
	if (!input || !valid) {
		return Response.json({ error: "input must be { type: \"start-overview\" } | { type: \"start-detail\" | \"stay\", toolCallId }" }, { status: 400 });
	}

	if (isTurnRunning(id)) return Response.json({ error: "A turn is running." }, { status: 409 });

	// Validate against current truth after the body await.
	const chat = getChat(id);
	if (!chat) return Response.json({ error: "Unknown chat" }, { status: 404 });

	if (input.type === "stay") {
		const offer = passOfferState(chat.messages);
		if (!offer || offer.toolCallId !== toolCallId) return Response.json({ error: "No detail-pass offer is open." }, { status: 400 });
		stores.chatStore.saveMessages(id, [...chat.messages, newPassStayMessage(toolCallId!, Date.now())]);
		emit("record-changed", { chatId: id });
		return Response.json({ ok: true });
	}

	const passInput: ChatInput = input.type === "start-overview"
		? { type: "pass-start", pass: "overview" }
		: { type: "pass-start", pass: "detail", toolCallId: toolCallId! };
	try {
		inputAppends(chat, passInput);
	} catch (err) {
		if (err instanceof ChatInputError) return Response.json({ error: err.message }, { status: 400 });
		throw err;
	}
	if (input.type === "start-overview") stores.chatStore.setTeachingStyle(id, "overview-first");

	const res = await handleChatInput(id, passInput);
	if (!res.ok) return res;
	// Nobody else reads the stream; drain it so the turn finishes and persists.
	void res.arrayBuffer().catch(() => undefined);
	return Response.json({ ok: true });
}
