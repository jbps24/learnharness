import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	archivedSessions,
	buildSessionTree,
	type SessionTreeNode,
	type SourceOrganization,
} from "../src/core/index.ts";

type S = { id: string; title: string; updatedAt: string; kind?: "teach" | "practice"; archivedAt?: string };
const s = (id: string, title: string, day: number, archivedDay?: number): S => ({
	id,
	title,
	updatedAt: `2026-01-${String(day).padStart(2, "0")}T00:00:00.000Z`,
	...(archivedDay === undefined ? {} : { archivedAt: `2026-02-${String(archivedDay).padStart(2, "0")}T00:00:00.000Z` }),
});
const folder = (id: string, name: string, parentId: string | null = null) => ({
	id,
	name,
	parentId,
	createdAt: "2026-01-01T00:00:00.000Z",
});
const org = (folders: ReturnType<typeof folder>[], placements: Record<string, string | null>): SourceOrganization => ({
	version: 1,
	folders,
	placements: Object.fromEntries(Object.entries(placements).map(([id, folderId]) => [id, { folderId }])),
});
const shape = (nodes: SessionTreeNode<S>[]): unknown[] =>
	nodes.map((n) => (n.type === "session" ? n.session.id : { [n.folder.id]: shape(n.children) }));

describe("archivedSessions", () => {
	// plan 040 part 2: sessions without archivedAt are excluded
	it("excludes non-archived sessions", () => {
		const sessions = [s("a", "Active", 5), s("b", "Archived", 2, 10), s("c", "Also active", 8)];
		assert.deepEqual(archivedSessions(sessions, { query: "" }).map((x) => x.id), ["b"]);
	});

	// plan 040 part 2: order by archivedAt desc, ties by id
	it("orders by archivedAt descending and breaks ties by id", () => {
		const sessions = [
			s("s2", "Older", 9, 3),
			s("s3", "Tie B", 1, 10),
			s("s1", "Tie A", 2, 10),
			s("s4", "Newest", 1, 15),
		];
		assert.deepEqual(archivedSessions(sessions, { query: "" }).map((x) => x.id), ["s4", "s1", "s3", "s2"]);
	});

	// plan 040 part 2: include filter narrows archived sessions
	it("applies the include filter", () => {
		const sessions = [
			{ ...s("t1", "Teach lecture", 1, 5), kind: "teach" as const },
			{ ...s("p1", "Practice drill", 2, 8), kind: "practice" as const },
		];
		assert.deepEqual(
			archivedSessions(sessions, { query: "", include: (x) => (x.kind ?? "teach") === "teach" }).map((x) => x.id),
			["t1"],
		);
	});

	// plan 040 part 2: query filters by fuzzyScore and ranks by score descending
	it("filters by fuzzyScore and ranks by score when query is non-empty", () => {
		const sessions = [
			s("a", "Intro to optics", 1, 20),
			s("b", "optics", 2, 5),
			s("c", "Optics basics", 3, 10),
			s("d", "Thermodynamics", 4, 25),
		];
		// "optics" (exact) > "Optics basics" (prefix) > "Intro to optics" (substring); "Thermodynamics" excluded
		assert.deepEqual(archivedSessions(sessions, { query: "optics" }).map((x) => x.id), ["b", "c", "a"]);
	});

	// plan 040 part 2: whitespace-only query behaves like empty query
	it("treats a whitespace-only query as empty", () => {
		const sessions = [s("a", "Alpha", 1, 5), s("b", "Beta", 2, 10)];
		assert.deepEqual(archivedSessions(sessions, { query: "   " }).map((x) => x.id), ["b", "a"]);
	});

	// plan 040 part 2: empty input returns empty array
	it("returns an empty array for empty input", () => {
		assert.deepEqual(archivedSessions([], { query: "" }), []);
	});

	// plan 040 part 2: buildSessionTree with archive-excluding include hides a folder whose chats are all archived
	it("buildSessionTree with archive-excluding include hides a folder whose chats are all archived", () => {
		const organization = org(
			[folder("f-arch", "Archived only"), folder("f-mix", "Mixed"), folder("f-empty", "Empty")],
			{ a1: "f-arch", a2: "f-mix", active1: "f-mix" },
		);
		const sessions = [
			s("a1", "Archived lecture", 5, 10),
			s("a2", "Archived in mixed", 4, 12),
			s("active1", "Active lecture", 3),
		];
		const tree = buildSessionTree(sessions, organization, { query: "", include: (x) => !x.archivedAt });
		assert.deepEqual(shape(tree), [{ "f-mix": ["active1"] }, { "f-empty": [] }]);
	});
});
