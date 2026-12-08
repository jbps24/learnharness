import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import type { Tool } from "@earendil-works/pi-ai";
import { ANTIGRAVITY_FALLBACK_MODEL, ANTIGRAVITY_NO_ANSWER, createAntigravityStream, type RunAntigravity } from "../src/agent/antigravity/stream.ts";
import { ANTIGRAVITY_MODELS } from "../src/agent/antigravity/provider.ts";

const hydrogen = ANTIGRAVITY_MODELS.find((m) => m.id === "gemini-4-hydrogen")!;
const quizTool: Tool = { name: "quiz", description: "Ask a quiz", parameters: { type: "object", properties: { question: { type: "string" } }, required: ["question"] } };
const context = normalizeContext({ systemPrompt: "Teach carefully", tools: [quizTool], messages: [{ role: "user", content: "Teach addition", timestamp: 0 }] });

function fakeRunSequence(outputs: Record<string, unknown>[]): { run: RunAntigravity; calls: { args: string[]; cwd: string; prompt: string }[] } {
	const calls: { args: string[]; cwd: string; prompt: string }[] = [];
	let index = 0;
	const run: RunAntigravity = (_binary, args, options) => {
		const output = outputs[index++]!;
		calls.push({ args, cwd: options.cwd, prompt: readFileSync(options.cwd + "/request.txt", "utf8") });
		const lines = [
			JSON.stringify({ event: "step_update", step_update: { usage: { input_tokens: 100, output_tokens: 20, cache_read_tokens: 30 } } }),
			JSON.stringify({ event: "result", result: output }),
		].join("\n") + "\n";
		return spawn(process.execPath, ["-e", `process.stdin.resume(); process.stdin.on('end', () => { process.stdout.write(${JSON.stringify(lines)}); process.exitCode=0; });`], { stdio: "pipe" });
	};
	return { run, calls };
}

function envelopeResult(text: string, toolCalls: { name: string; arguments: Record<string, unknown> }[] = [], response = "Clean response") {
	return { status: "SUCCESS", structured_output: { text, toolCalls }, response };
}

// plan 031 part 1: written [tool call ...] in structured_output.text triggers Sonnet retry and returns clean second try
test("written [tool call ...] in structured_output.text triggers Sonnet retry", async () => {
	const { run, calls } = fakeRunSequence([
		envelopeResult('Recap.\n\n[tool call explain] {"correctAnswer":"x', [], "Clean response"),
		envelopeResult("Second try"),
	]);
	const stream = createAntigravityStream(run, () => "/fake/agy")(hydrogen, context);
	const result = await stream.result();
	for await (const _event of stream) { /* drain */ }
	assert.equal(calls.length, 2);
	const secondArgs = calls[1]!.args;
	assert.equal(secondArgs[secondArgs.indexOf("--model") + 1], ANTIGRAVITY_FALLBACK_MODEL);
	assert.equal(result.stopReason, "stop");
	assert.deepEqual(result.content, [{ type: "text", text: "Second try" }]);
	assert.equal(result.model, "claude-sonnet-5-5");
});

// plan 031 part 1: reuse inventedTurns pattern (line start, [user], [assistant], [tool call ...], [tool result ...]) on structured_output.text
test("written [user], [assistant], or [tool result ...] at line start in structured_output.text triggers Sonnet retry", async () => {
	for (const badText of ["[user]\nhello", "[assistant]\nhi", "Intro\n[tool result explain]\n{}"]) {
		const { run, calls } = fakeRunSequence([
			envelopeResult(badText, [], "Clean response"),
			envelopeResult("Clean retry"),
		]);
		const stream = createAntigravityStream(run, () => "/fake/agy")(hydrogen, context);
		const result = await stream.result();
		for await (const _event of stream) { /* drain */ }
		assert.equal(calls.length, 2, `expected 2 runs for ${JSON.stringify(badText)}`);
		assert.equal(result.model, ANTIGRAVITY_FALLBACK_MODEL);
		assert.deepEqual(result.content, [{ type: "text", text: "Clean retry" }]);
	}
});

// plan 031 part 1: both runs with a written call in structured_output.text error with ANTIGRAVITY_NO_ANSWER
test("both runs with a written call in structured_output.text error with ANTIGRAVITY_NO_ANSWER", async () => {
	const { run, calls } = fakeRunSequence([
		envelopeResult('Recap.\n\n[tool call explain] {"correctAnswer":"x', [], "Clean response"),
		envelopeResult("Again\n[tool call quiz] {}", [], "Clean response"),
	]);
	const stream = createAntigravityStream(run, () => "/fake/agy")(hydrogen, context);
	const result = await stream.result();
	for await (const _event of stream) { /* drain */ }
	assert.equal(calls.length, 2);
	assert.equal(result.stopReason, "error");
	assert.equal(result.errorMessage, ANTIGRAVITY_NO_ANSWER);
});

// plan 031 part 1: inline [tool call ...] not at line start in structured_output.text keeps 1 run and the text
test("inline [tool call ...] not at line start in structured_output.text keeps 1 run and the text", async () => {
	const { run, calls } = fakeRunSequence([
		envelopeResult("see [tool call quiz] here"),
	]);
	const stream = createAntigravityStream(run, () => "/fake/agy")(hydrogen, context);
	const result = await stream.result();
	for await (const _event of stream) { /* drain */ }
	assert.equal(calls.length, 1);
	assert.equal(result.stopReason, "stop");
	assert.deepEqual(result.content, [{ type: "text", text: "see [tool call quiz] here" }]);
	assert.equal(result.model, "gemini-4-hydrogen");
});

// plan 031 part 1: valid envelope with real toolCalls and clean text uses 1 run (no regression)
test("valid envelope with real toolCalls and clean text uses 1 run", async () => {
	const { run, calls } = fakeRunSequence([
		envelopeResult("Try this", [{ name: "quiz", arguments: { question: "1+1?" } }]),
	]);
	const stream = createAntigravityStream(run, () => "/fake/agy")(hydrogen, context);
	const result = await stream.result();
	for await (const _event of stream) { /* drain */ }
	assert.equal(calls.length, 1);
	assert.equal(result.stopReason, "toolUse");
	assert.equal(result.content[0]?.type, "text");
	assert.equal(result.content[1]?.type, "toolCall");
	assert.equal(result.model, "gemini-4-hydrogen");
});
