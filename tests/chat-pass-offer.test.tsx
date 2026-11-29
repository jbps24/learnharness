import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { Conversation } from "../components/ai-elements/conversation.tsx";
import { BreakDock } from "../components/break-dock.tsx";
import { DockOverlay, openPassOffer } from "../components/chat.tsx";
import { PassDock } from "../components/pass-dock.tsx";
import type { LhMessage } from "../src/core/native-messages.ts";
import { newPassStartMessage, newPassStayMessage } from "../src/core/passes.ts";
import { renderWithInteractionLayers } from "./interaction-layer-render.tsx";

const USAGE = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function startDetailPassCall(id: string, callId: string): LhMessage {
	return {
		id,
		role: "assistant",
		content: [{ type: "toolCall", id: callId, name: "start_detail_pass", arguments: {} }],
		api: "anthropic-messages",
		provider: "anthropic",
		model: "claude",
		usage: USAGE,
		stopReason: "toolUse",
		timestamp: 1,
	};
}

function startDetailPassResult(id: string, callId: string): LhMessage {
	return {
		id,
		role: "toolResult",
		toolCallId: callId,
		toolName: "start_detail_pass",
		content: [{ type: "text", text: "ok" }],
		details: { ok: true },
		isError: false,
		timestamp: 2,
	};
}

function renderDock(messages: readonly LhMessage[], busy: boolean, breakOpen = false) {
	const offer = openPassOffer(messages, busy);
	return renderWithInteractionLayers(
		<Conversation>
			<DockOverlay
				pending={null}
				onPrepareBuiltin={() => {}}
				onBuiltinPendingInput={() => false}
				onPrepareThinking={() => {}}
				pendingThinkingInput={false}
				onPreparePluginQuestion={async () => false}
				preparing={false}
				preparationStatus={null}
				pluginAvailable={false}
				pluginReady={true}
				onPluginMicAvailable={() => {}}
				onPluginSend={async () => false}
				onPluginDismiss={async () => {}}
				unreadablePlugin={false}
				reconciliation="ready"
				onRetrySync={() => {}}
				onSaveQuestionDraft={() => {}}
				compactionRunning={false}
				practice={null}
				onSubmitThinking={() => {}}
				requiresReveal={false}
				readingThinking=""
				readingThinkingRevision={0}
				onReadingThinking={() => {}}
				phase="teach"
				turns={[]}
				contextTokens={null}
				cliContextWindow={null}
				composer={<div data-testid="composer-stub" />}
				onSubmitAnswer={() => {}}
				chatId="c1"
				onModelChange={() => {}}
				onReserve={() => {}}
				onOpenPlan={() => {}}
				queuedSteers={[]}
				breakOffer={breakOpen ? (
					<BreakDock
						lengthMinutes={10}
						busy={false}
						onTake={() => {}}
						onSkip={() => {}}
					/>
				) : undefined}
				passOffer={offer ? (
					<PassDock
						busy={busy}
						onStartDetail={() => {}}
						onStay={() => {}}
					/>
				) : undefined}
			/>
		</Conversation>,
	);
}

describe("Chat passOffer gating", () => {
	// plan 024 part 5: passOffer gates on !busy like breakOffer
	it("openPassOffer hides an open offer while busy and exposes it once idle", () => {
		const messages: LhMessage[] = [
			startDetailPassCall("a1", "sdp1"),
			startDetailPassResult("r1", "sdp1"),
		];
		assert.equal(openPassOffer(messages, true), null);
		assert.deepEqual(openPassOffer(messages, false), { toolCallId: "sdp1" });
	});

	it("openPassOffer returns null when no offer is open even when idle", () => {
		const started: LhMessage[] = [
			startDetailPassCall("a1", "sdp1"),
			startDetailPassResult("r1", "sdp1"),
			newPassStartMessage("detail", 3),
		];
		const stayed: LhMessage[] = [
			startDetailPassCall("a2", "sdp2"),
			startDetailPassResult("r2", "sdp2"),
			newPassStayMessage("sdp2", 3),
		];
		assert.equal(openPassOffer([], false), null);
		assert.equal(openPassOffer(started, false), null);
		assert.equal(openPassOffer(stayed, false), null);
	});

	it("keeps the composer while busy and shows PassDock once the turn ends", () => {
		const messages: LhMessage[] = [
			startDetailPassCall("a1", "sdp1"),
			startDetailPassResult("r1", "sdp1"),
		];

		const busyDoc = parseHTML(renderDock(messages, true)).document;
		assert.ok(busyDoc.querySelector('[data-testid="composer-stub"]'), "composer stays while turn runs");
		assert.equal(busyDoc.querySelector('[data-testid="pass-dock"]'), null);

		const idleDoc = parseHTML(renderDock(messages, false)).document;
		assert.ok(idleDoc.querySelector('[data-testid="pass-dock"]'), "PassDock replaces composer once turn ends");
		assert.equal(idleDoc.querySelector('[data-testid="composer-stub"]'), null);
	});

	it("gives breakOffer priority over passOffer when both are open", () => {
		const messages: LhMessage[] = [
			startDetailPassCall("a1", "sdp1"),
			startDetailPassResult("r1", "sdp1"),
		];
		const doc = parseHTML(renderDock(messages, false, true)).document;
		assert.ok(doc.querySelector('[data-testid="break-dock"]'));
		assert.equal(doc.querySelector('[data-testid="pass-dock"]'), null);
		assert.equal(doc.querySelector('[data-testid="composer-stub"]'), null);
	});
});
