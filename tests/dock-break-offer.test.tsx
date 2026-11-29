import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import type { PendingQuestion } from "../src/core/index.ts";

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.defineProperty(dom.document, "compatMode", { value: "CSS1Compat" });
class TestObserver {
	observe() {}
	unobserve() {}
	disconnect() {}
	takeRecords() { return []; }
}
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	SVGElement: dom.window.SVGElement ?? dom.window.Element,
	Node: dom.window.Node,
	IS_REACT_ACT_ENVIRONMENT: true,
	ResizeObserver: TestObserver,
	MutationObserver: TestObserver,
	requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) as unknown as number,
	cancelAnimationFrame: (id: number) => clearTimeout(id),
	matchMedia: () => ({
		matches: false,
		media: "",
		onchange: null,
		addListener() {},
		removeListener() {},
		addEventListener() {},
		removeEventListener() {},
		dispatchEvent: () => false,
	}),
	getComputedStyle: () => ({
		fontSize: "16px",
		lineHeight: "24px",
		borderTopWidth: "0px",
		borderBottomWidth: "0px",
		paddingTop: "0px",
		paddingBottom: "0px",
		overflowY: "visible",
	}),
	fetch: async (input: RequestInfo | URL) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
		if (url === "/api/models") return Response.json({ models: [], providers: [], slots: {} });
		return Response.json({});
	},
});
dom.window.HTMLElement.prototype.getAnimations = () => [];
dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({
	top: 0, left: 0, right: 700, bottom: 100, width: 700, height: 100, x: 0, y: 0, toJSON() {},
});

const { Conversation } = await import("../components/ai-elements/conversation.tsx");
const { DockOverlay } = await import("../components/chat.tsx");
const { InteractionLayersProvider } = await import("../components/interaction-layers.tsx");
const { BreakDock } = await import("../components/break-dock.tsx");

async function mountDock(props: {
	breakOffer?: React.ReactNode;
	pending?: PendingQuestion | null;
	practice?: { toolCallId: string; input: unknown } | null;
}) {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	const render = async () => {
		await act(async () => {
			root.render(
				<InteractionLayersProvider><Conversation>
					<DockOverlay
						pending={props.pending ?? null}
						onPrepareBuiltin={() => ({ ok: false as const, error: "" }) as never}
						onBuiltinPendingInput={() => false}
						onPrepareThinking={() => ({ ok: false as const, error: "" }) as never}
						pendingThinkingInput={false}
						onPreparePluginQuestion={() => ({ ok: false as const, error: "" }) as never}
						preparing={false}
						preparationStatus={null}
						pluginAvailable={false}
						pluginReady={false}
						onPluginMicAvailable={() => {}}
						onPluginSend={async () => false}
						onPluginDismiss={async () => {}}
						unreadablePlugin={false}
						reconciliation="ready"
						onRetrySync={() => {}}
						onSaveQuestionDraft={() => {}}
						compactionRunning={false}
						practice={props.practice ?? null}
						onSubmitThinking={() => {}}
						requiresReveal={false}
						readingThinking=""
						readingThinkingRevision={0}
						onReadingThinking={() => {}}
						phase="teach"
						turns={[]}
						contextTokens={null}
						cliContextWindow={null}
						composer={<div data-testid="test-composer">composer</div>}
						onSubmitAnswer={() => {}}
						chatId="c1"
						onModelChange={() => {}}
						onReserve={() => {}}
						onOpenPlan={() => {}}
						queuedSteers={[]}
						breakOffer={props.breakOffer}
					/>
				</Conversation></InteractionLayersProvider>,
			);
		});
	};
	await render();
	return {
		host,
		async unmount() {
			await act(async () => root.unmount());
			host.remove();
		},
	};
}

describe("DockOverlay breakOffer", () => {
	// plan 023 part 1: DockOverlay with breakOffer set and no question/practice renders break-dock and not the composer
	it("renders break-dock instead of the composer when breakOffer is set", async () => {
		const mounted = await mountDock({
			breakOffer: (
				<BreakDock
					lengthMinutes={10}
					learningMinutes={46}
					busy={false}
					onTake={() => {}}
					onSkip={() => {}}
				/>
			),
		});
		try {
			assert.ok(mounted.host.querySelector('[data-testid="break-dock"]'));
			assert.equal(mounted.host.querySelector('[data-testid="test-composer"]'), null);
		} finally {
			await mounted.unmount();
		}
	});

	// plan 023 part 1: DockOverlay without breakOffer renders the composer
	it("renders the composer when breakOffer is undefined", async () => {
		const mounted = await mountDock({});
		try {
			assert.ok(mounted.host.querySelector('[data-testid="test-composer"]'));
			assert.equal(mounted.host.querySelector('[data-testid="break-dock"]'), null);
		} finally {
			await mounted.unmount();
		}
	});

	// plan 023 owner decision 7: a practice problem keeps priority over the break card
	it("renders the practice dock instead of break-dock when a practice problem is open", async () => {
		const mounted = await mountDock({
			practice: { toolCallId: "p1", input: { statement: "Practice problem" } },
			breakOffer: (
				<BreakDock
					lengthMinutes={10}
					busy={false}
					onTake={() => {}}
					onSkip={() => {}}
				/>
			),
		});
		try {
			assert.equal(mounted.host.querySelector('[data-testid="break-dock"]'), null);
			assert.equal(mounted.host.querySelector('[data-testid="test-composer"]'), null);
		} finally {
			await mounted.unmount();
		}
	});

	// plan 023 part 1: with a pending question and breakOffer, the question dock wins
	it("renders the question dock instead of break-dock when a question is pending", async () => {
		const pending: PendingQuestion = {
			key: "m1:0",
			messageId: "m1",
			contentIndex: 0,
			toolCallId: "q1",
			tool: "probe",
			input: {
				question: "What is 2 + 2?",
				options: [{ label: "3" }, { label: "4" }],
				correctAnswer: "4",
				explanation: "2 + 2 = 4.",
			},
		};
		const mounted = await mountDock({
			pending,
			breakOffer: (
				<BreakDock
					lengthMinutes={10}
					learningMinutes={46}
					busy={false}
					onTake={() => {}}
					onSkip={() => {}}
				/>
			),
		});
		try {
			assert.ok(mounted.host.querySelector('[data-find-part="dock"]'));
			assert.equal(mounted.host.querySelector('[data-testid="break-dock"]'), null);
			assert.equal(mounted.host.querySelector('[data-testid="test-composer"]'), null);
		} finally {
			await mounted.unmount();
		}
	});
});
