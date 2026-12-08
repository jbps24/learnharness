/**
 * Plan 035 part 1: side questions on agy never take the lesson's workspace
 * or touch its stored link (<DATA_ROOT>/agy/<chatId>/link.json).
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage } from "@earendil-works/pi-ai";

// ── the seam, BEFORE any config-loading import ─────────────────────────────
const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-agy-side-question-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { streamSideAnswer } = await import("../src/agent/side-chat.ts");
const { ANTIGRAVITY_MODELS } = await import("../src/agent/antigravity/provider.ts");
const { createAntigravityStream } = await import("../src/agent/antigravity/stream.ts");
const { readLink, writeLink } = await import("../src/agent/antigravity/link.ts");
const { CLAUDE_CODE_PROVIDER } = await import("../src/agent/claude-code/constants.ts");
import type { RunAntigravity } from "../src/agent/antigravity/stream.ts";
import type { PiEngine } from "../src/agent/models.ts";

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

function fakeAgyRun(conversationId: string, text: string): { run: RunAntigravity; calls: { args: string[]; cwd: string }[] } {
	const calls: { args: string[]; cwd: string }[] = [];
	const run: RunAntigravity = (_binary, args, options) => {
		calls.push({ args, cwd: options.cwd });
		const lines = [
			JSON.stringify({ event: "init", conversation_id: conversationId }),
			JSON.stringify({ event: "step_update", step_update: { usage: { input_tokens: 10, output_tokens: 5, cache_read_tokens: 0 } } }),
			JSON.stringify({ event: "result", result: { status: "SUCCESS", structured_output: { text, toolCalls: [] } } }),
		].join("\n") + "\n";
		return spawn(process.execPath, ["-e", `process.stdin.resume(); process.stdin.on('end', () => { process.stdout.write(${JSON.stringify(lines)}); process.exitCode=0; });`], { stdio: "pipe" });
	};
	return { run, calls };
}

describe("agy side-question link isolation", () => {
	// plan 035 part 1: a side question on agy runs with no sessionId; the chat's stored link is unchanged afterwards (same conversationId, fingerprint, messageCount)
	it("passes no sessionId on agy and leaves an existing lesson link unchanged", async () => {
		const chatId = "chat_with_link";
		const originalLink = {
			conversationId: "conv-lesson-original",
			fingerprint: "fp-lesson-original",
			model: "gemini-4-hydrogen",
			messageCount: 4,
		};
		writeLink(chatId, originalLink);

		const { run, calls } = fakeAgyRun("conv-side-new", "Side answer.");
		const agyStream = createAntigravityStream(run, () => "/fake/agy");
		let seenSessionId: string | undefined = "sentinel";
		const engine: PiEngine = {
			model: ANTIGRAVITY_MODELS.find((m) => m.id === "gemini-4-hydrogen")!,
			streamFn: (model, context, options) => {
				seenSessionId = options?.sessionId;
				return agyStream(model, context, options);
			},
		};

		const result = await streamSideAnswer({
			engine,
			instructions: "SIDE-INSTRUCTIONS",
			turns: [{ role: "user", text: "What does this mean?" }],
			chatId,
		});

		assert.equal(result.outcome, "done");
		assert.equal(result.text, "Side answer.");
		assert.equal(seenSessionId, undefined);
		assert.equal(calls.length, 1);
		assert.ok(!calls[0]!.args.includes("--conversation"));
		assert.equal(fs.existsSync(calls[0]!.cwd), false);
		assert.deepEqual(readLink(chatId), originalLink);
	});

	// plan 035 part 1: no <DATA_ROOT>/agy/<id>/ folder is created for a side question on agy, and its temporary folder is removed after the run
	it("creates no <DATA_ROOT>/agy/<id>/ folder when no link exists", async () => {
		const chatId = "chat_without_link";
		const chatAgyDir = path.join(TMP_DATA, "agy", chatId);
		assert.equal(fs.existsSync(chatAgyDir), false);

		const { run, calls } = fakeAgyRun("conv-side-ephemeral", "Ephemeral answer.");
		const agyStream = createAntigravityStream(run, () => "/fake/agy");
		let seenSessionId: string | undefined = "sentinel";
		const engine: PiEngine = {
			model: ANTIGRAVITY_MODELS.find((m) => m.id === "gemini-4-hydrogen")!,
			streamFn: (model, context, options) => {
				seenSessionId = options?.sessionId;
				return agyStream(model, context, options);
			},
		};

		const result = await streamSideAnswer({
			engine,
			instructions: "SIDE-INSTRUCTIONS",
			turns: [{ role: "user", text: "Quick question" }],
			chatId,
		});

		assert.equal(result.outcome, "done");
		assert.equal(seenSessionId, undefined);
		assert.equal(calls.length, 1);
		assert.equal(fs.existsSync(calls[0]!.cwd), false);
		assert.equal(fs.existsSync(chatAgyDir), false);
		assert.equal(readLink(chatId), null);
	});

	// plan 035 part 1: a side question on another non-Claude-Code provider still passes the chat id as sessionId
	it("still passes chatId as sessionId for another non-Claude-Code provider", async () => {
		const faux = createFauxCore({});
		faux.appendResponses([() => fauxAssistantMessage("Short answer.")]);
		let seenSessionId: string | undefined;
		const engine: PiEngine = {
			model: { ...faux.getModel(), provider: "opencode-go", id: "claude-haiku-5-5" },
			streamFn: (model, context, options) => {
				seenSessionId = options?.sessionId;
				return faux.streamSimple(model, context, options);
			},
		};

		const result = await streamSideAnswer({
			engine,
			instructions: "SIDE-INSTRUCTIONS",
			turns: [{ role: "user", text: "Why?" }],
			chatId: "chat_opencode",
		});

		assert.equal(result.outcome, "done");
		assert.equal(seenSessionId, "chat_opencode");
	});

	// plan 035 part 1: other providers keep today's rule: the chat id as sessionId, none for Claude Code
	it("still passes no sessionId for Claude Code", async () => {
		const faux = createFauxCore({});
		faux.appendResponses([() => fauxAssistantMessage("Claude Code answer.")]);
		let seenSessionId: string | undefined = "sentinel";
		const engine: PiEngine = {
			model: { ...faux.getModel(), provider: CLAUDE_CODE_PROVIDER, id: "claude-sonnet-4-6" },
			streamFn: (model, context, options) => {
				seenSessionId = options?.sessionId;
				return faux.streamSimple(model, context, options);
			},
		};

		const result = await streamSideAnswer({
			engine,
			instructions: "SIDE-INSTRUCTIONS",
			turns: [{ role: "user", text: "Why?" }],
			chatId: "chat_claude_code",
		});

		assert.equal(result.outcome, "done");
		assert.equal(seenSessionId, undefined);
	});
});
