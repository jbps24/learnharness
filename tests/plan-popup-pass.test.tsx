import assert from "node:assert/strict";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { PlanDiagram, PlanPopup, type PopupMessage } from "../components/plan-block.tsx";
import { blockLayout, chartMeasure } from "../components/plan-layout.ts";
import type { PlanTree } from "../src/core/contracts.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import { newPassStartMessage } from "../src/core/passes.ts";
import { renderWithInteractionLayers as renderToStaticMarkup } from "./interaction-layer-render.tsx";

const TREE: PlanTree = {
	nodes: [
		{ id: "a", title: "Alpha" },
		{ id: "b", title: "Beta" },
	],
	edges: [{ from: "a", to: "b" }],
	version: 1,
};

const POPUP_MESSAGES: PopupMessage[] = [
	{
		parts: [
			{ type: "tool-plan_init", state: "output-available", output: { ok: true, tree: TREE } },
		],
	},
];

const USAGE = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function assistantCall(id: string, callId: string, name: string, args: Record<string, unknown> = {}): LhMessage {
	return {
		id,
		role: "assistant",
		content: [{ type: "toolCall", id: callId, name, arguments: args as never }],
		api: "anthropic-messages",
		provider: "anthropic",
		model: "claude",
		usage: USAGE,
		stopReason: "toolUse",
		timestamp: 1,
	};
}

function toolOk(id: string, callId: string, toolName: string, details: Record<string, unknown>): LhMessage {
	return {
		id,
		role: "toolResult",
		toolCallId: callId,
		toolName,
		content: [{ type: "text", text: "ok" }],
		details: details as never,
		isError: false,
		timestamp: 2,
	};
}

function taughtSessionPrefix(): LhMessage[] {
	return [
		assistantCall("m1", "pd1", "probe_done"),
		toolOk("m2", "pd1", "probe_done", { ok: true }),
		assistantCall("m3", "q0", "quiz", { nodeId: "a" }),
		toolOk("m4", "q0", "quiz", { kind: "quiz", correct: true }),
	];
}

function mountPopup(ui: React.ReactElement, fn: (doc: Document) => void) {
	const { window, document } = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
	const g = globalThis as unknown as Record<string, unknown>;
	const prev = {
		IS_REACT_ACT_ENVIRONMENT: g.IS_REACT_ACT_ENVIRONMENT,
		window: g.window,
		document: g.document,
		HTMLElement: g.HTMLElement,
		Element: g.Element,
		Node: g.Node,
	};
	g.IS_REACT_ACT_ENVIRONMENT = true;
	g.window = window;
	g.document = document;
	g.HTMLElement = window.HTMLElement;
	g.Element = window.Element;
	g.Node = window.Node;
	const root = createRoot(document.getElementById("root")!);
	try {
		act(() => {
			root.render(<InteractionLayersProvider>{ui}</InteractionLayersProvider>);
		});
		fn(document);
	} finally {
		act(() => {
			root.unmount();
		});
		g.IS_REACT_ACT_ENVIRONMENT = prev.IS_REACT_ACT_ENVIRONMENT;
		g.window = prev.window;
		g.document = prev.document;
		g.HTMLElement = prev.HTMLElement;
		g.Element = prev.Element;
		g.Node = prev.Node;
	}
}

describe("PlanPopup pass UI", () => {
	// plan 024 part 5: PlanPopup header shows Overview pass label
	it("shows Overview pass label in header during an overview pass", () => {
		const nativeMessages: LhMessage[] = [
			...taughtSessionPrefix(),
			newPassStartMessage("overview", 10),
		];
		const html = renderToStaticMarkup(
			<PlanPopup messages={POPUP_MESSAGES} nativeMessages={nativeMessages} onClose={() => {}} />,
		);
		assert.ok(html.includes("Overview pass"), html);
	});

	// plan 024 part 5: PlanPopup header shows Detail pass label
	it("shows Detail pass label in header during a detail pass", () => {
		const nativeMessages: LhMessage[] = [
			...taughtSessionPrefix(),
			newPassStartMessage("overview", 10),
			newPassStartMessage("detail", 20),
		];
		const html = renderToStaticMarkup(
			<PlanPopup messages={POPUP_MESSAGES} nativeMessages={nativeMessages} onClose={() => {}} />,
		);
		assert.ok(html.includes("Detail pass"), html);
	});

	// plan 024 part 5: PlanPopup header omits pass label outside a pass
	it("shows no pass label when there is no pass-start marker", () => {
		const html = renderToStaticMarkup(
			<PlanPopup messages={POPUP_MESSAGES} nativeMessages={taughtSessionPrefix()} onClose={() => {}} />,
		);
		assert.ok(!html.includes("Overview pass"), html);
		assert.ok(!html.includes("Detail pass"), html);
	});

	// plan 024 part 5: Start overview pass is disabled before teaching
	it("disables Start overview pass before teaching (probe phase)", () => {
		const probeOnly: LhMessage[] = [
			assistantCall("p1", "pq1", "probe", { question: "What do you know?" }),
		];
		const html = renderToStaticMarkup(
			<PlanPopup
				messages={POPUP_MESSAGES}
				nativeMessages={probeOnly}
				onClose={() => {}}
				onStartOverviewPass={() => {}}
			/>,
		);
		const btn = [...parseHTML(html).document.querySelectorAll("button")].find((b) =>
			(b.textContent ?? "").includes("Start overview pass"),
		);
		assert.ok(btn, "expected Start overview pass button");
		assert.equal(btn.hasAttribute("disabled"), true);
	});

	// plan 024 part 5: Start overview pass is disabled while busy
	it("disables Start overview pass while busy", () => {
		const html = renderToStaticMarkup(
			<PlanPopup
				messages={POPUP_MESSAGES}
				nativeMessages={taughtSessionPrefix()}
				onClose={() => {}}
				busy={true}
				onStartOverviewPass={() => {}}
			/>,
		);
		const btn = [...parseHTML(html).document.querySelectorAll("button")].find((b) =>
			(b.textContent ?? "").includes("Start overview pass"),
		);
		assert.ok(btn, "expected Start overview pass button");
		assert.equal(btn.hasAttribute("disabled"), true);
	});

	// plan 024 part 5: Start overview pass is disabled while a question is open
	it("disables Start overview pass while a question is open", () => {
		const withOpenQuestion: LhMessage[] = [
			...taughtSessionPrefix(),
			assistantCall("q1", "qc1", "quiz", { nodeId: "a" }),
		];
		const html = renderToStaticMarkup(
			<PlanPopup
				messages={POPUP_MESSAGES}
				nativeMessages={withOpenQuestion}
				onClose={() => {}}
				onStartOverviewPass={() => {}}
			/>,
		);
		const btn = [...parseHTML(html).document.querySelectorAll("button")].find((b) =>
			(b.textContent ?? "").includes("Start overview pass"),
		);
		assert.ok(btn, "expected Start overview pass button");
		assert.equal(btn.hasAttribute("disabled"), true);
	});

	// plan 024 part 5: Start overview pass is disabled while an offer is open
	it("disables Start overview pass while an offer is open", () => {
		const html = renderToStaticMarkup(
			<PlanPopup
				messages={POPUP_MESSAGES}
				nativeMessages={taughtSessionPrefix()}
				onClose={() => {}}
				offerOpen={true}
				onStartOverviewPass={() => {}}
			/>,
		);
		const btn = [...parseHTML(html).document.querySelectorAll("button")].find((b) =>
			(b.textContent ?? "").includes("Start overview pass"),
		);
		assert.ok(btn, "expected Start overview pass button");
		assert.equal(btn.hasAttribute("disabled"), true);
	});

	// plan 024 part 5: Start overview pass confirms before calling onStartOverviewPass and Cancel aborts
	it("requires confirm before calling onStartOverviewPass and Cancel aborts", () => {
		let calls = 0;
		mountPopup(
			<PlanPopup
				messages={POPUP_MESSAGES}
				nativeMessages={taughtSessionPrefix()}
				onClose={() => {}}
				onStartOverviewPass={() => { calls++; }}
			/>,
			(document) => {
				const startBtn = [...document.querySelectorAll("button")].find((b) =>
					(b.textContent ?? "").includes("Start overview pass"),
				);
				assert.ok(startBtn, "expected Start overview pass button");
				assert.equal(startBtn.hasAttribute("disabled"), false);

				act(() => {
					startBtn.click();
				});
				assert.equal(calls, 0, "clicking Start overview pass opens confirm without calling yet");
				const cancelBtn = [...document.querySelectorAll("button")].find((b) =>
					(b.textContent ?? "").includes("Cancel"),
				);
				assert.ok(cancelBtn, "expected Cancel button in confirm");
				act(() => {
					cancelBtn.click();
				});
				assert.equal(calls, 0, "Cancel leaves onStartOverviewPass uncalled");

				const startBtnAgain = [...document.querySelectorAll("button")].find((b) =>
					(b.textContent ?? "").includes("Start overview pass"),
				);
				assert.ok(startBtnAgain);
				act(() => {
					startBtnAgain.click();
				});
				const confirmBtn = [...document.querySelectorAll("button")].find((b) => {
					const text = b.textContent ?? "";
					return /confirm|start overview pass/i.test(text) && !text.includes("Cancel");
				});
				assert.ok(confirmBtn, "expected confirm button");
				act(() => {
					confirmBtn.click();
				});
				assert.equal(calls, 1);
			},
		);
	});

	// plan 024 part 5: PlanPopup marks overviewMisses nodes only during a detail pass
	it("marks nodes from overviewMisses only during a detail pass", () => {
		const overviewMessages: LhMessage[] = [
			...taughtSessionPrefix(),
			newPassStartMessage("overview", 10),
			assistantCall("qa1", "qca", "quiz", { nodeId: "a" }),
			toolOk("qa2", "qca", "quiz", { kind: "quiz", correct: false }),
			assistantCall("qb1", "qcb", "quiz", { nodeId: "b" }),
			toolOk("qb2", "qcb", "quiz", { kind: "quiz", correct: true }),
		];

		const inOverviewHtml = renderToStaticMarkup(
			<PlanPopup messages={POPUP_MESSAGES} nativeMessages={overviewMessages} onClose={() => {}} />,
		);
		const inOverviewDoc = parseHTML(inOverviewHtml).document;
		assert.equal(
			inOverviewDoc.querySelector('[data-testid="plan-node-a"]')?.getAttribute("data-overview-miss"),
			null,
		);

		const detailMessages: LhMessage[] = [
			...overviewMessages,
			newPassStartMessage("detail", 20),
		];
		const inDetailHtml = renderToStaticMarkup(
			<PlanPopup messages={POPUP_MESSAGES} nativeMessages={detailMessages} onClose={() => {}} />,
		);
		const inDetailDoc = parseHTML(inDetailHtml).document;
		assert.equal(
			inDetailDoc.querySelector('[data-testid="plan-node-a"]')?.getAttribute("data-overview-miss"),
			"true",
		);
		assert.equal(
			inDetailDoc.querySelector('[data-testid="plan-node-b"]')?.getAttribute("data-overview-miss"),
			null,
		);
	});

	// plan 024 part 5: PlanDiagram marks nodes in overviewMissIds
	it("PlanDiagram renders missed marker only on nodes in overviewMissIds", () => {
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
		assert.equal(doc.querySelector('[data-testid="plan-node-a"]')?.getAttribute("data-overview-miss"), "true");
		assert.equal(doc.querySelector('[data-testid="plan-node-b"]')?.getAttribute("data-overview-miss"), null);
	});
});
