/**
 * THE ARTIFACT-UI ROUTE (owner, 2026-10-07): persists the learner's invert
 * switch so it survives session navigation and restarts. A figure with a job
 * record saves on that record (ui.inverted); a demo, or a figure with no job
 * record, saves on its steer message (details.ui.inverted). Modeled on the
 * dismissal route's SILENCE: no wake, no agent, no tokens — the record is
 * the only state that moves, and the client already holds the toggled state
 * optimistically. The job write announces `jobs-changed` like every job
 * write, and keeps `updatedAt`: a display choice is not job activity.
 *
 * Guards: 404 unknown chat, 400 for a body that isn't exactly one of
 * { input: { messageId, inverted } } or { input: { jobId, inverted } }, for a
 * messageId that targets no demo/visual steer, or a jobId that is not a done
 * visual job of this chat.
 */
import { setSteerUiInverted, type SteerDetails } from "@/src/core";
import { getChat, stores } from "@/src/server";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
	const { id } = await ctx.params;
	const chat = getChat(id);
	if (!chat) return Response.json({ error: "Unknown chat" }, { status: 404 });

	const body = (await req.json().catch(() => null)) as { input?: unknown } | null;
	const input = body?.input as { messageId?: unknown; jobId?: unknown; inverted?: unknown } | null | undefined;
	if (
		!input ||
		typeof input !== "object" ||
		(typeof input.messageId === "string") === (typeof input.jobId === "string") ||
		typeof input.inverted !== "boolean"
	) {
		return Response.json(
			{ error: "input must be { messageId: string, inverted: boolean } or { jobId: string, inverted: boolean }" },
			{ status: 400 },
		);
	}

	if (typeof input.jobId === "string") {
		const job = stores.jobStore.getJob(input.jobId);
		if (!job || job.chatId !== id || job.kind !== "visual" || job.status !== "done") {
			return Response.json({ error: "No finished figure job with that id" }, { status: 400 });
		}
		stores.jobStore.updateJob(input.jobId, { ui: { inverted: input.inverted }, updatedAt: job.updatedAt });
		return Response.json({ ok: true });
	}
	const messageId = input.messageId as string;

	// Honesty: the target must actually be a demo/figure steer.
	const target = chat.messages.find((m) => m.id === messageId);
	const details = target ? ((target as { details?: unknown }).details as Partial<SteerDetails> | undefined) : undefined;
	if (!details || (details.kind !== "demo" && details.kind !== "visual")) {
		return Response.json({ error: "No demo/figure steer with that message id" }, { status: 400 });
	}

	const messages = setSteerUiInverted(chat.messages, messageId, input.inverted);
	stores.chatStore.saveMessages(id, messages);
	return Response.json({ ok: true });
}
