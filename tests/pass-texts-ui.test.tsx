import assert from "node:assert/strict";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { DraftShell } from "../components/new-session.tsx";
import { PassDivider } from "../components/pass-divider.tsx";
import { PassDock } from "../components/pass-dock.tsx";
import { PlanDiagram, PlanPopup, type PopupMessage } from "../components/plan-block.tsx";
import { blockLayout, chartMeasure } from "../components/plan-layout.ts";
import type { PlanTree } from "../src/core/contracts.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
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

function mountUi(ui: React.ReactElement, fn: (doc: Document) => void) {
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

describe("pass UI texts", () => {
	// plan 024 part 6: PassDock heading 'Overview done' and line 'Every node has had its overview. Next: the detail pass, from unit 1.'
	it("PassDock renders confirmed heading and line", () => {
		const html = renderToStaticMarkup(
			<PassDock
				busy={false}
				onStartDetail={() => {}}
				onStay={() => {}}
			/>,
		);
		const doc = parseHTML(`<!doctype html><html><body>${html}</body></html>`).document;
		const text = doc.body.textContent ?? "";
		assert.ok(text.includes("Overview done"), text);
		assert.ok(text.includes("Every node has had its overview. Next: the detail pass, from unit 1."), text);
	});

	// plan 024 part 6: PlanPopup confirm step title 'Start an overview pass?', body, and 'Start' / 'Cancel' buttons
	it("PlanPopup confirm step shows confirmed title, body, Start and Cancel buttons", () => {
		mountUi(
			<PlanPopup
				messages={POPUP_MESSAGES}
				nativeMessages={taughtSessionPrefix()}
				onClose={() => {}}
				onStartOverviewPass={() => {}}
			/>,
			(document) => {
				const startOverviewBtn = [...document.querySelectorAll("button")].find((b) =>
					(b.textContent ?? "").includes("Start overview pass"),
				);
				assert.ok(startOverviewBtn, "expected Start overview pass button");
				act(() => {
					startOverviewBtn.click();
				});
				const text = document.body.textContent ?? "";
				assert.ok(text.includes("Start an overview pass?"), text);
				assert.ok(
					text.includes(
						"The tutor goes through every node briefly, one check each, then offers a detail pass. The conversation so far is replaced by the lesson record.",
					),
					text,
				);
				const buttonLabels = [...document.querySelectorAll("button")].map((b) => (b.textContent ?? "").trim());
				assert.ok(buttonLabels.includes("Start"), `expected Start button, got ${JSON.stringify(buttonLabels)}`);
				assert.ok(buttonLabels.includes("Cancel"), `expected Cancel button, got ${JSON.stringify(buttonLabels)}`);
				assert.ok(!buttonLabels.includes("Confirm"), `did not expect Confirm button, got ${JSON.stringify(buttonLabels)}`);
			},
		);
	});

	// plan 024 part 6: amber circle in PlanDiagram carries SVG <title> 'Missed in the overview pass'
	it("PlanDiagram amber missed circle carries SVG title Missed in the overview pass", () => {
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
		const titleEl = doc.querySelector('[data-testid="plan-node-a"] circle title');
		assert.ok(titleEl, "expected <title> inside the missed marker <circle>");
		assert.equal(titleEl.textContent, "Missed in the overview pass");
		assert.equal(doc.querySelector('[data-testid="plan-node-b"] title'), null);
	});

	// plan 024 part 6: new-session visible label 'Teaching style', button titles, and muted description for selected choice
	it("DraftShell shows Teaching style label, button titles, and selected description", () => {
		const fullHtml = renderToStaticMarkup(
			<DraftShell
				busy={false}
				text=""
				onChange={() => {}}
				onSend={() => {}}
				mode="teach"
				teachingStyle="full"
			/>,
		);
		const fullDoc = parseHTML(`<!doctype html><html><body>${fullHtml}</body></html>`).document;
		const fullGroup = fullDoc.querySelector('[data-testid="teaching-style"]');
		assert.ok(fullGroup, 'expected data-testid="teaching-style"');
		const fullText = fullDoc.body.textContent ?? "";
		assert.ok(fullText.includes("Teaching style"), fullText);

		const buttons = [...fullGroup.querySelectorAll("button")];
		const fullBtn = buttons.find((b) => (b.textContent ?? "").trim() === "Full depth");
		const overviewBtn = buttons.find((b) => (b.textContent ?? "").trim() === "Overview first");
		assert.ok(fullBtn && overviewBtn, "expected Full depth and Overview first buttons");
		assert.equal(fullBtn.getAttribute("title"), "Every node in depth, once.");
		assert.equal(overviewBtn.getAttribute("title"), "All nodes briefly first, then again in depth. Good for exam prep.");
		assert.ok(fullText.includes("Every node in depth, once."), fullText);
		assert.ok(!fullText.includes("All nodes briefly first, then again in depth. Good for exam prep."), fullText);
		assert.ok(fullText.indexOf("Teaching style") < fullText.indexOf("Full depth"), fullText);

		const overviewHtml = renderToStaticMarkup(
			<DraftShell
				busy={false}
				text=""
				onChange={() => {}}
				onSend={() => {}}
				mode="teach"
				teachingStyle="overview-first"
			/>,
		);
		const overviewText = parseHTML(`<!doctype html><html><body>${overviewHtml}</body></html>`).document.body.textContent ?? "";
		assert.ok(overviewText.includes("All nodes briefly first, then again in depth. Good for exam prep."), overviewText);
		assert.ok(!overviewText.includes("Every node in depth, once."), overviewText);
	});

	// plan 024 part 6: data-pass-start divider renders 'Overview pass' / 'Detail pass'
	it("PassDivider renders Overview pass and Detail pass", () => {
		const overviewHtml = renderToStaticMarkup(<PassDivider data={{ pass: "overview" }} />);
		assert.ok(overviewHtml.includes("Overview pass"), overviewHtml);
		assert.ok(!overviewHtml.includes("Detail pass"), overviewHtml);

		const detailHtml = renderToStaticMarkup(<PassDivider data={{ pass: "detail" }} />);
		assert.ok(detailHtml.includes("Detail pass"), detailHtml);
		assert.ok(!detailHtml.includes("Overview pass"), detailHtml);
	});
});
