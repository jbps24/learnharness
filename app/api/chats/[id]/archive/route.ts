import { getChat, stores } from "@/src/server";

/** The sidebar's Archive / Unarchive action (plan 040). Not conversation activity. */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	if (!getChat(id)) return Response.json({ error: "Not found" }, { status: 404 });

	const body = await req.json().catch(() => null);
	if (!body || typeof body !== "object" || typeof (body as { archived?: unknown }).archived !== "boolean") {
		return Response.json({ error: "Expected { archived: boolean }" }, { status: 400 });
	}

	const record = stores.chatStore.setArchived(id, (body as { archived: boolean }).archived, new Date().toISOString());
	return Response.json({ archivedAt: record.archivedAt ?? null });
}
