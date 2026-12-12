/**
 * How I learn (plan 059): the learner's global teaching profile.
 *
 * GET → { revision, entries: [{ id, text }] }
 * PUT → { revision, entries: [{ id?, text }] }: replaces the list. 400 with the error
 *       text for a malformed body or invalid entries; 409 when `revision` is not the
 *       current one; 403 for a cross-origin request.
 */
import { readHowILearn, replaceHowILearn, subscriptionRequestOrigin } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(_request: Request): Promise<Response> {
	return Response.json(readHowILearn());
}

export async function PUT(request: Request): Promise<Response> {
	const origin = request.headers.get("origin");
	const site = request.headers.get("sec-fetch-site");
	if ((origin !== null && origin !== subscriptionRequestOrigin(request)) || (site !== null && site !== "same-origin")) {
		return Response.json({ error: "How I learn can only be changed from LearnHarness itself." }, { status: 403 });
	}
	const body = (await request.json().catch(() => null)) as { revision?: unknown; entries?: unknown } | null;
	if (typeof body !== "object" || body === null || Array.isArray(body) || typeof body.revision !== "number" || !Array.isArray(body.entries)) {
		return Response.json({ error: "Expected { revision: number, entries: [{ id?: string, text: string }] }" }, { status: 400 });
	}
	const entries: Array<{ id?: string; text: string }> = [];
	for (const item of body.entries as unknown[]) {
		const row = item as { id?: unknown; text?: unknown } | null;
		if (typeof row !== "object" || row === null || typeof row.text !== "string" || (row.id !== undefined && typeof row.id !== "string")) {
			return Response.json({ error: "Expected { revision: number, entries: [{ id?: string, text: string }] }" }, { status: 400 });
		}
		entries.push(row.id === undefined ? { text: row.text } : { id: row.id, text: row.text });
	}
	const result = replaceHowILearn(entries, body.revision);
	if (!result.ok) return Response.json({ error: result.error }, { status: result.conflict ? 409 : 400 });
	return Response.json({ revision: result.revision, entries: result.entries });
}
