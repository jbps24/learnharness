import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { HowILearn } from "../src/core/contracts/how-i-learn.ts";
import type { ServerEvent } from "../src/core/events.ts";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-how-i-learn-route-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { subscribe } = await import("../src/core/index.ts");
const route = await import("../app/api/how-i-learn/route.ts");

function putRequest(body: unknown): Request {
	return new Request("http://localhost/api/how-i-learn", {
		method: "PUT",
		headers: {
			"Content-Type": "application/json",
			origin: "http://localhost",
		},
		body: typeof body === "string" ? body : JSON.stringify(body),
	});
}

beforeEach(() => {
	fs.rmSync(path.join(TMP_DATA, "how-i-learn.json"), { force: true });
});

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

describe("how-i-learn route", () => {
	// plan 059 part 1: GET /api/how-i-learn returns { revision, entries }
	it("GET returns empty list and revision 0 initially", async () => {
		const res = await route.GET(new Request("http://localhost/api/how-i-learn"));
		assert.equal(res.status, 200);
		assert.deepEqual(await res.json(), { revision: 0, entries: [] });
	});

	// plan 059 part 1: PUT saves entries, emits how-i-learn-changed, and GET reflects the saved list
	it("PUT saves entries, emits how-i-learn-changed, and returns the saved list", async () => {
		const events: ServerEvent[] = [];
		const off = subscribe((e) => {
			if (e.type === "how-i-learn-changed") events.push(e);
		});
		try {
			const putRes = await route.PUT(
				putRequest({
					revision: 0,
					entries: [
						{ text: "  Keep it\nconcise  " },
						{ id: "e5", text: "Show worked steps" },
					],
				}),
			);
			assert.equal(putRes.status, 200);
			const saved = (await putRes.json()) as HowILearn;
			assert.equal(saved.revision, 1);
			assert.equal(saved.entries.length, 2);
			assert.equal(saved.entries[0]?.text, "Keep it concise");
			assert.match(saved.entries[0]?.id ?? "", /^e\d+$/);
			assert.notEqual(saved.entries[0]?.id, "e5");
			assert.deepEqual(saved.entries[1], { id: "e5", text: "Show worked steps" });
			assert.equal(events.length, 1);

			const getRes = await route.GET(new Request("http://localhost/api/how-i-learn"));
			assert.equal(getRes.status, 200);
			assert.deepEqual(await getRes.json(), saved);
		} finally {
			off();
		}
	});

	// plan 059 part 1: PUT returns 400 with exact error texts for invalid payloads and entries
	it("PUT returns 400 with verbatim error texts on invalid entries or malformed body", async () => {
		const tooMany = await route.PUT(
			putRequest({
				revision: 0,
				entries: Array.from({ length: 21 }, (_, i) => ({ text: `item ${i}` })),
			}),
		);
		assert.equal(tooMany.status, 400);
		assert.deepEqual(await tooMany.json(), { error: "At most 20 entries." });

		const emptyText = await route.PUT(
			putRequest({ revision: 0, entries: [{ text: " \n " }] }),
		);
		assert.equal(emptyText.status, 400);
		assert.deepEqual(await emptyText.json(), { error: "Text is required for add and change." });

		const tooLong = await route.PUT(
			putRequest({ revision: 0, entries: [{ text: "x".repeat(201) }] }),
		);
		assert.equal(tooLong.status, 400);
		assert.deepEqual(await tooLong.json(), { error: "Keep each entry under 200 characters." });

		for (const bad of ["not-json", {}, { revision: "0", entries: [] }, { revision: 0, entries: "bad" }]) {
			const res = await route.PUT(putRequest(bad));
			assert.equal(res.status, 400, JSON.stringify(bad));
		}
	});

	// plan 059 part 1: PUT has the same-origin guard of the other settings routes (403, nothing saved)
	it("PUT with a foreign Origin is rejected with 403 and saves nothing", async () => {
		const res = await route.PUT(
			new Request("http://localhost/api/how-i-learn", {
				method: "PUT",
				headers: { "Content-Type": "application/json", origin: "https://evil.example" },
				body: JSON.stringify({ revision: 0, entries: [{ text: "Sneaky" }] }),
			}),
		);
		assert.equal(res.status, 403);
		const getRes = await route.GET(new Request("http://localhost/api/how-i-learn"));
		assert.deepEqual(await getRes.json(), { revision: 0, entries: [] });
	});

	// plan 059 part 1: PUT returns 409 with exact conflict message when revision differs
	it("PUT returns 409 when expected revision does not match current revision", async () => {
		const first = await route.PUT(putRequest({ revision: 0, entries: [{ text: "First" }] }));
		assert.equal(first.status, 200);

		const conflict = await route.PUT(putRequest({ revision: 0, entries: [{ text: "Stale" }] }));
		assert.equal(conflict.status, 409);
		assert.deepEqual(await conflict.json(), {
			error: "The list changed while you were editing. Close and reopen to see the new list.",
		});
	});
});
