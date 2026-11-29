import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { DraftShell } from "../components/new-session.tsx";
import { PassDivider } from "../components/pass-divider.tsx";
import { PlanDiagram } from "../components/plan-block.tsx";
import { blockLayout, chartMeasure } from "../components/plan-layout.ts";
import { createTeacherTools } from "../src/agent/tools.ts";
import type { ChatRecord, PlanTree } from "../src/core/contracts.ts";
import { newAnswerResult, type LhMessage } from "../src/core/native-messages.ts";
import { newPassStartMessage } from "../src/core/passes.ts";
import type { ChatStore, JobStore } from "../src/core/ports.ts";
import { renderWithInteractionLayers as renderToStaticMarkup } from "./interaction-layer-render.tsx";

const T0 = 1_700_000_000_000;
const BREAKS = { enabled: true, intervalMinutes: 45, lengthMinutes: 5, resetMinutes: 5 };
const USAGE = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

const TREE: PlanTree = {
	nodes: [
		{ id: "a", title: "Alpha" },
		{ id: "b", title: "Beta" },
	],
	edges: [{ from: "a", to: "b" }],
	version: 1,
};

function answeredQuiz(callId: string, nodeId: string, timestamp: number): LhMessage[] {
	return [
		{
			id: `m_${callId}`,
			role: "assistant",
			content: [
				{
					type: "toolCall",
					id: callId,
					name: "quiz",
					arguments: {
						question: "What is 2+2?",
						options: [{ label: "3" }, { label: "4" }],
						correctAnswer: "4",
						nodeId,
					} as never,
				},
			],
			api: "faux",
			provider: "synthetic",
			model: "synthetic",
			usage: USAGE,
			stopReason: "toolUse",
			timestamp,
		},
		{
			...newAnswerResult(callId, "quiz", {
				kind: "quiz",
				questionText: "What is 2+2?",
				dontKnow: false,
				answers: ["4"],
				answeredAt: "2026-11-27T00:00:00.000Z",
			}),
			timestamp: timestamp + 1,
		},
	];
}

async function offer(messages: LhMessage[]) {
	const record: ChatRecord = {
		id: "chat_1",
		title: "Test",
		createdAt: "2026-11-27T00:00:00.000Z",
		updatedAt: "2026-11-27T00:00:00.000Z",
		messages,
		tree: TREE,
	};
	const store = { getChat: (id: string) => (id === record.id ? record : null) } as unknown as ChatStore;
	const tool = createTeacherTools({
		chatId: "chat_1",
		chatStore: store,
		jobStore: {} as unknown as JobStore,
		spawn: () => {},
		breaks: () => BREAKS,
		now: () => T0,
	}).start_detail_pass!;
	const res = await tool.execute("call_sdp", {});
	return res.content[0]?.type === "text" ? res.content[0].text : "";
}

describe("pass texts: mutant guards", () => {
	it("a single unreached node still blocks the detail-pass offer", async () => {
		const text = await offer([
			{ id: "u1", role: "user", content: "hi", timestamp: T0 },
			newPassStartMessage("overview", T0 + 200),
			...answeredQuiz("q_a", "a", T0 + 300),
		]);
		assert.equal(text, "The overview has not reached every node yet: b.");
	});

	it("an unreached first node blocks the detail-pass offer", async () => {
		const text = await offer([
			{ id: "u1", role: "user", content: "hi", timestamp: T0 },
			newPassStartMessage("overview", T0 + 200),
			...answeredQuiz("q_b", "b", T0 + 300),
		]);
		assert.equal(text, "The overview has not reached every node yet: a.");
	});

	it("teaching-style buttons mark only the selected style as pressed", () => {
		for (const [style, pressed] of [
			["full", { "Full depth": "true", "Overview first": "false" }],
			["overview-first", { "Full depth": "false", "Overview first": "true" }],
		] as const) {
			const html = renderToStaticMarkup(
				<DraftShell busy={false} text="" onChange={() => {}} onSend={() => {}} mode="teach" teachingStyle={style} />,
			);
			const doc = parseHTML(`<!doctype html><html><body>${html}</body></html>`).document;
			const buttons = [...doc.querySelectorAll('[data-testid="teaching-style"] button')];
			for (const [label, value] of Object.entries(pressed)) {
				const b = buttons.find((x) => (x.textContent ?? "").trim() === label);
				assert.equal(b?.getAttribute("aria-pressed"), value, `${style}/${label}`);
			}
		}
	});

	it("pass divider keeps dashed rules and centered alignment", () => {
		const doc = parseHTML(renderToStaticMarkup(<PassDivider data={{ pass: "overview" }} />)).document;
		const root = doc.querySelector('[data-testid="pass-divider"]')!;
		assert.ok((root.getAttribute("class") ?? "").includes("items-center"));
		const rules = [...root.querySelectorAll("span[aria-hidden]")];
		assert.equal(rules.length, 2);
		for (const r of rules) assert.ok((r.getAttribute("class") ?? "").includes("border-dashed"));
	});

	it("missed marker sits at the top-right corner of the node box", () => {
		const layout = blockLayout(TREE.nodes, TREE.edges, chartMeasure);
		const html = renderToStaticMarkup(
			<PlanDiagram
				layout={layout}
				nodes={TREE.nodes}
				edges={TREE.edges}
				statusOf={() => "upcoming"}
				markerId="m"
				overviewMissIds={new Set(["a"])}
			/>,
		);
		const doc = parseHTML(html).document;
		const node = doc.querySelector('[data-testid="plan-node-a"]')!;
		const rect = node.querySelector("rect")!;
		const circle = node.querySelector("circle")!;
		assert.equal(circle.getAttribute("cx"), rect.getAttribute("width"));
		assert.equal(circle.getAttribute("cy"), "0");
	});
});
