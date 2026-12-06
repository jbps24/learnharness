import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	drawnBoundaries,
	drawnExchangeCount,
	findHits,
	findUnits,
	initialDrawnStart,
	projectView,
	type LhMessage,
	type SideChatThread,
} from "../src/core/index.ts";

function buildEightExchanges(): LhMessage[] {
	const messages: LhMessage[] = [];
	for (let k = 1; k <= 8; k++) {
		messages.push({
			id: `u${k}`,
			role: "user",
			content: `alpha ${k}`,
			timestamp: k * 100,
		} as never);
		messages.push({
			id: `a${k}`,
			role: "assistant",
			content: [{ type: "text", text: `reply alpha ${k}` }],
			timestamp: k * 100 + 50,
		} as never);
	}
	return messages;
}

describe("find-drawn-scope", () => {
	// plan 047 part 1: findUnits with drawnStart = boundary after user 3 gives no unit with source message index below that boundary, and findHits finds only matches at or after start
	it("findUnits with drawnStart skips earlier native messages and findHits only returns drawn matches", () => {
		const native = buildEightExchanges();
		const boundaries = drawnBoundaries(native);
		const startAfterUser3 = boundaries[3]!; // index 5 (a3)
		assert.equal(startAfterUser3, 5);

		const indexById = new Map(native.map((m, i) => [m.id, i]));
		const units = findUnits({
			native,
			view: projectView(native),
			sideThreads: [],
			pendingQuestionVisible: false,
			drawnStart: startAfterUser3,
		});

		assert.ok(units.length > 0);
		for (const unit of units) {
			const idx = indexById.get(unit.sourceMessageId);
			assert.ok(idx !== undefined && idx >= startAfterUser3, `unexpected unit from index ${idx}`);
		}

		const hits = findHits(units, "alpha");
		assert.equal(hits.length, 11);
		for (const hit of hits) {
			const unit = units.find((u) => u.key === hit.unitKey)!;
			assert.ok((indexById.get(unit.sourceMessageId) ?? -1) >= startAfterUser3);
		}
	});

	// plan 047 part 1: findUnits skips undrawn messages and side threads before extracting any text
	it("findUnits does not read content of undrawn native messages or messages of undrawn side threads", () => {
		const clean = buildEightExchanges();
		const view = projectView(clean);
		const start = drawnBoundaries(clean)[3]!;
		let reads = 0;
		const native = clean.map((m, i) => {
			if (i >= start) return m;
			const copy: Record<string, unknown> = { ...(m as unknown as Record<string, unknown>) };
			Object.defineProperty(copy, "content", {
				enumerable: true,
				get() {
					reads++;
					return (m as unknown as { content: unknown }).content;
				},
			});
			return copy as unknown as LhMessage;
		});
		const oldThread = {
			id: "st-old",
			anchor: { messageId: "a1", partId: "a1-t0", blockIndex: 0, blockText: "reply" },
			createdAt: "2026-12-06T00:00:00.000Z",
		} as unknown as SideChatThread;
		Object.defineProperty(oldThread, "messages", {
			enumerable: true,
			get() {
				reads++;
				return [{ id: "sm", role: "user", text: "alpha old", at: "2026-12-06T00:00:01.000Z" }];
			},
		});

		findUnits({ native, view, sideThreads: [oldThread], pendingQuestionVisible: false, drawnStart: start });
		assert.equal(reads, 0);
	});

	// plan 047 part 1: drawnStart 0 or omitted searches the whole history
	it("findUnits with drawnStart 0 or omitted searches every message", () => {
		const native = buildEightExchanges();
		const view = projectView(native);
		const omitted = findUnits({ native, view, sideThreads: [], pendingQuestionVisible: false });
		const zero = findUnits({ native, view, sideThreads: [], pendingQuestionVisible: false, drawnStart: 0 });

		assert.deepEqual(zero, omitted);
		assert.equal(findHits(omitted, "alpha").length, 16);
	});

	// plan 047 part 1: side thread whose source message is before drawnStart gives no units; one whose source is drawn does
	it("side threads before drawnStart give no units while drawn side threads do", () => {
		const native = buildEightExchanges();
		const startAfterUser3 = drawnBoundaries(native)[3]!; // index 5 (a3)
		const sideThreads: SideChatThread[] = [
			{
				id: "st-old",
				anchor: { messageId: "a1", partId: "a1-t0", blockIndex: 0, blockText: "reply" },
				open: false,
				createdAt: "2026-12-06T00:00:00.000Z",
				messages: [{ id: "sm-old", role: "user", text: "alpha old side", at: "2026-12-06T00:00:01.000Z" }],
			},
			{
				id: "st-new",
				anchor: { messageId: "a4", partId: "a4-t0", blockIndex: 0, blockText: "reply" },
				open: false,
				createdAt: "2026-12-06T00:00:02.000Z",
				messages: [{ id: "sm-new", role: "user", text: "alpha drawn side", at: "2026-12-06T00:00:03.000Z" }],
			},
		];

		const units = findUnits({
			native,
			view: projectView(native),
			sideThreads,
			pendingQuestionVisible: false,
			drawnStart: startAfterUser3,
		});

		assert.equal(units.some((u) => u.sideThreadId === "st-old"), false);
		assert.equal(units.some((u) => u.sideThreadId === "st-new"), true);
	});

	// plan 047 part 1: pending dock question is included whatever drawnStart is when pendingQuestionVisible is true
	it("pending dock question is included regardless of drawnStart", () => {
		const native: LhMessage[] = [
			...buildEightExchanges(),
			{
				id: "a-pending",
				role: "assistant",
				content: [
					{
						type: "toolCall",
						id: "q-pending",
						name: "quiz",
						arguments: {
							question: "Dock alpha question?",
							options: [{ label: "Yes", value: "yes" }, { label: "No", value: "no" }],
							explanation: "Yes is correct.",
							correctAnswer: "yes",
						},
					},
				],
				timestamp: 999,
			} as never,
		];

		const units = findUnits({
			native,
			view: projectView(native),
			sideThreads: [],
			pendingQuestionVisible: true,
			drawnStart: native.length,
		});

		const dockUnit = units.find((u) => u.key === "dock");
		assert.ok(dockUnit);
		assert.equal(findHits(units, "Dock alpha").length, 1);
	});

	// plan 047 part 1: plan-unit labels are read from the whole native history so a plan call before drawnStart still labels drawn units
	it("plan-unit title before drawnStart still labels drawn units", () => {
		const planResult: LhMessage = {
			id: "r-plan",
			role: "toolResult",
			toolCallId: "c-plan",
			toolName: "plan_init",
			content: [],
			isError: false,
			details: {
				ok: true,
				tree: { nodes: [], edges: [], units: [{ id: "unit-1", title: "Foundations", nodeIds: [] }], version: 1 },
			},
			timestamp: 10,
		} as never;
		const native = [planResult, ...buildEightExchanges()];
		const startAfterUser3 = drawnBoundaries(native)[3]!;

		const units = findUnits({
			native,
			view: projectView(native),
			sideThreads: [],
			pendingQuestionVisible: false,
			drawnStart: startAfterUser3,
		});

		assert.ok(units.length > 0);
		for (const unit of units) {
			assert.deepEqual(unit.unit, { index: 1, title: "Foundations" });
		}
	});

	// plan 047 part 1: drawnExchangeCount counts drawnBoundaries b > 0 with b >= start and returns 0 for empty session
	it("drawnExchangeCount returns 0 for empty, 8 for start 0, 5 for 5 exchanges back, and 1 for 1 exchange", () => {
		assert.equal(drawnExchangeCount([], 0), 0);

		const native = buildEightExchanges();
		assert.equal(drawnExchangeCount(native, 0), 8);
		assert.equal(drawnExchangeCount(native, initialDrawnStart(native)), 5);

		const boundaries = drawnBoundaries(native);
		assert.equal(drawnExchangeCount(native, boundaries[boundaries.length - 1]!), 1);
	});
});
