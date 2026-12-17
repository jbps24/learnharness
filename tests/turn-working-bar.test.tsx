import React from "react";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { DockOverlay } from "../components/chat.tsx";
import { Conversation } from "../components/ai-elements/conversation.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";

(globalThis as Record<string, unknown>).React = React;

const noop = () => {};
const asyncNoop = async () => {};

function renderDock(overrides: Partial<React.ComponentProps<typeof DockOverlay>> = {}) {
	return renderToStaticMarkup(
		<InteractionLayersProvider>
			<Conversation>
				<DockOverlay
					pending={null}
					onPrepareBuiltin={(async () => undefined) as never}
					onBuiltinPendingInput={() => false}
					onPrepareThinking={(async () => undefined) as never}
					pendingThinkingInput={false}
					onPreparePluginQuestion={(async () => undefined) as never}
					preparing={false}
					preparationStatus={null}
					pluginAvailable={false}
					pluginReady={true}
					onPluginMicAvailable={noop}
					onPluginSend={async () => false}
					onPluginDismiss={asyncNoop}
					unreadablePlugin={false}
					reconciliation="ready"
					onRetrySync={noop}
					onSaveQuestionDraft={noop}
					compactionRunning={false}
					practice={null}
					onSubmitThinking={noop}
					requiresReveal={false}
					readingThinking=""
					readingThinkingRevision={0}
					onReadingThinking={noop}
					phase="probe"
					turns={[]}
					contextTokens={null}
					cliContextWindow={null}
					composer={<div>composer</div>}
					onSubmitAnswer={noop}
					chatId="test-chat"
					onModelChange={noop}
					onReserve={noop}
					onOpenPlan={noop}
					queuedSteers={[]}
					working={null}
					{...overrides}
				/>
			</Conversation>
		</InteractionLayersProvider>,
	);
}

function extractWorkingBar(html: string): string | null {
	const match = html.match(/<div\b[^>]*data-testid="turn-working-bar"[^>]*>[\s\S]*?<\/div>/);
	return match ? match[0] : null;
}

// plan 061 part 1: DockOverlay with working: { evaluating: false } renders turn-working-bar containing THINKING…
test("DockOverlay with working: { evaluating: false } renders turn-working-bar containing THINKING…", () => {
	const html = renderDock({ working: { evaluating: false } });
	const bar = extractWorkingBar(html);
	assert.ok(bar, "expected turn-working-bar to be rendered");
	assert.match(bar, /\brole="status"/);
	assert.match(bar, /\baria-live="polite"/);
	assert.ok(bar.includes("THINKING…"));
	assert.ok(!bar.includes("EVALUATING…"));
	assert.match(bar, /data-testid="braille-spinner"/);
	assert.match(bar, /aria-label="Thinking"/);
});

// plan 061 part 1: DockOverlay with { evaluating: true } contains EVALUATING… and not THINKING…
test("DockOverlay with working: { evaluating: true } renders turn-working-bar containing EVALUATING… and not THINKING…", () => {
	const html = renderDock({ working: { evaluating: true } });
	const bar = extractWorkingBar(html);
	assert.ok(bar, "expected turn-working-bar to be rendered");
	assert.ok(bar.includes("EVALUATING…"));
	assert.ok(!bar.includes("THINKING…"));
	assert.match(bar, /aria-label="Evaluating"/);
});

// plan 061 part 1: DockOverlay with working: null renders no bar
test("DockOverlay with working: null renders no turn-working-bar", () => {
	const html = renderDock({ working: null });
	assert.equal(extractWorkingBar(html), null);
});

// plan 061 part 1: the working bar shows over both the composer and the question dock
test("DockOverlay renders turn-working-bar over the question dock as well as the composer", () => {
	const html = renderDock({
		working: { evaluating: false },
		pending: {
			key: "q1",
			messageId: "m1",
			contentIndex: 0,
			toolCallId: "tc1",
			tool: "ask_user_question",
			input: { question: "Which one?", options: [{ label: "A" }, { label: "B" }] },
		} as never,
	});
	const bar = extractWorkingBar(html);
	assert.ok(bar, "expected turn-working-bar to be rendered over the question dock");
	assert.ok(bar.includes("THINKING…"));
});

// plan 061 part 1: transcript column no longer contains THINKING… while a turn is submitted / in flight; the bar does
test("Chat transcript column no longer renders PendingTurnIndicator while DockOverlay receives working", () => {
	const source = fs.readFileSync(path.join(process.cwd(), "components/chat.tsx"), "utf8");
	const transcriptStart = source.indexOf('data-session-find-root=""');
	const spacerStart = source.indexOf('data-testid="dock-spacer"', transcriptStart);
	assert.ok(transcriptStart !== -1 && spacerStart !== -1, "expected transcript column and dock-spacer in components/chat.tsx");
	const transcriptBlock = source.slice(transcriptStart, spacerStart);
	assert.equal(transcriptBlock.includes("<PendingTurnIndicator"), false, "transcript column must not render PendingTurnIndicator");

	const dockCallStart = source.indexOf("<DockOverlay", spacerStart);
	const dockCallEnd = source.indexOf("</Conversation>", dockCallStart);
	assert.ok(dockCallStart !== -1 && dockCallEnd !== -1, "expected DockOverlay call in Chat");
	const dockCall = source.slice(dockCallStart, dockCallEnd);
	assert.match(
		dockCall,
		/\bworking=\{\s*\(?\s*status === "submitted" \|\| turnInFlight\s*\)?\s*\?\s*\{ evaluating \}\s*:\s*null\s*\}/,
	);
	// plan 061 part 1: nothing else in the transcript block changes (Retry stays)
	assert.ok(transcriptBlock.includes('data-testid="retry-reply"'));
	assert.ok(transcriptBlock.includes('data-testid="retry-failed-turn"'));
});

// plan 061 part 1: the bar sits directly above the dock (above queued steers and reading-thinking field), no background
test("turn-working-bar is positioned above the dock content with no background", () => {
	const html = renderDock({
		working: { evaluating: false },
		queuedSteers: [{ id: "s1", text: "steer me" }],
		requiresReveal: true,
	});
	const bar = extractWorkingBar(html);
	assert.ok(bar, "expected turn-working-bar to be rendered");
	assert.doesNotMatch(bar.match(/<div\b[^>]*>/)![0], /\bbg-/);
	const barAt = html.indexOf(bar);
	const steerAt = html.indexOf("steer me");
	assert.ok(steerAt !== -1, "expected queued steer text to render");
	assert.ok(barAt < steerAt, "bar must come before the queued steer lines");
});

// plan 061 part 1: dock reserve reported while the bar shows equals the reserve without it
test("turn-working-bar is out-of-flow so dock reserve with the bar equals the reserve without it", () => {
	const withoutBar = renderDock({ working: null });
	const withBar = renderDock({ working: { evaluating: false } });
	const bar = extractWorkingBar(withBar);
	assert.ok(bar, "expected turn-working-bar to be rendered");
	assert.match(bar, /\babsolute\b/);
	assert.match(bar, /\bpointer-events-none\b/);
	assert.match(bar, /\bpl-4\b/);
	assert.match(bar, /\bpb-1\b/);
	assert.equal(withBar.replace(bar, ""), withoutBar, "in-flow dock markup must be unchanged when the working bar is shown");
});
