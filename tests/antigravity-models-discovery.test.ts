import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { getSupportedThinkingLevels, type Tool } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { ANTIGRAVITY_PROVIDER } from "../src/core/contracts/antigravity.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-agy-models-"));
const fakeAgy = path.join(scratch, process.platform === "win32" ? "agy.cmd" : "agy");
fs.writeFileSync(fakeAgy, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
process.env.LH_DATA_DIR = scratch;
process.env.LH_AGY_BINARY = fakeAgy;
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const { parseAgyModels } = await import("../src/agent/antigravity/models-discovery.ts");
const { ANTIGRAVITY_MODELS, createAntigravityProvider, currentAntigravityModels } = await import("../src/agent/antigravity/provider.ts");
const { createAntigravityStream, streamAntigravity } = await import("../src/agent/antigravity/stream.ts");
type RunAntigravity = import("../src/agent/antigravity/stream.ts").RunAntigravity;
const { discoverAntigravityModels, refreshAntigravityModels } = await import("../src/server/antigravity-models.ts");
const { writeSettings } = await import("../src/store/settings.ts");

const savedFile = path.join(scratch, "antigravity-models.json");

const SAMPLE_1_5_30 = [
	"Fetching available models...",
	"",
	"orchestrator\tOrchestrator",
	"orchestrator-default\tOrchestrator (Default)",
	"gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)",
	"gemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)",
	"gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)",
	"gemini-4-hydrogen-xhigh\tGemini 4 Hydrogen (XHigh)",
	"gemini-4-neon-low\tGemini 4 Neon (Low)",
	"gemini-4-neon-medium\tGemini 4 Neon (Medium)",
	"gemini-4-neon-high\tGemini 4 Neon (High)",
	"gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)",
	"gemini-4-carbon-low\tGemini 4 Carbon (Low)",
	"gemini-4-carbon-medium\tGemini 4 Carbon (Medium)",
	"gemini-4-carbon-high\tGemini 4 Carbon (High)",
	"claude-opus-5-5-low\tClaude Opus 5.5 (Low)",
	"claude-opus-5-5-medium\tClaude Opus 5.5 (Medium)",
	"claude-opus-5-5-high\tClaude Opus 5.5 (High)",
	"claude-sonnet-5-5-low\tClaude Sonnet 5.5 (Low)",
	"claude-sonnet-5-5-medium\tClaude Sonnet 5.5 (Medium)",
	"claude-sonnet-5-5-high\tClaude Sonnet 5.5 (High)",
].join("\n");

// plan 058 part 1 rule 1: parser splits lines on tab, skips non-tab/blank/Orchestrator/unknown-effort rows, preserves first-seen family order
test("parseAgyModels parses 1.5.30 output in first-seen order and skips non-tab, blank, Orchestrator, and unknown-effort rows", () => {
	assert.deepEqual(parseAgyModels(SAMPLE_1_5_30), [
		["gemini-4-hydrogen", "Gemini 4 Hydrogen", ["low", "medium", "high", "xhigh"]],
		["gemini-4-neon", "Gemini 4 Neon", ["low", "medium", "high", "xhigh"]],
		["gemini-4-carbon", "Gemini 4 Carbon", ["low", "medium", "high"]],
		["claude-opus-5-5", "Claude Opus 5.5", ["low", "medium", "high"]],
		["claude-sonnet-5-5", "Claude Sonnet 5.5", ["low", "medium", "high"]],
	]);
	assert.deepEqual(parseAgyModels(""), []);
	assert.deepEqual(parseAgyModels("Fetching available models...\n\norchestrator\tOrchestrator\n"), []);
});

// plan 058 part 1 rule 1: efforts ordered low..max without duplicates, case-insensitive name suffix, trimmed family name
test("parseAgyModels orders efforts canonically, deduplicates, matches case-insensitive name suffix, and trims family name", () => {
	const stdout = [
		"my-model.1-max\t  My Model 1  (max)",
		"my-model.1-xhigh\tMy Model 1 (xHigh)",
		"my-model.1-high\tMy Model 1 (HIGH)",
		"my-model.1-high\tMy Model 1 (High)",
		"my-model.1-medium\tMy Model 1 (medium)",
		"my-model.1-low\tMy Model 1 (low)",
	].join("\n");
	assert.deepEqual(parseAgyModels(stdout), [
		["my-model.1", "My Model 1", ["low", "medium", "high", "xhigh", "max"]],
	]);
});

// plan 058 part 1 rule 1: mismatched effort, id regex, 128-char/control-char name guards, and >100 families limit
test("parseAgyModels skips mismatched effort, invalid id patterns, overlong/empty/control-char names, and throws past 100 families", () => {
	const name128 = "A".repeat(128);
	const name129 = "B".repeat(129);
	const stdout = [
		"mismatch-low\tMismatch (High)",
		"missing-label-high\tMissing Label",
		"Upper-Case-low\tUpper Case (Low)",
		"-leading-dash-low\tLeading Dash (Low)",
		".leading-dot-low\tLeading Dot (Low)",
		"bad_underscore-low\tBad Underscore (Low)",
		"-low\tEmpty Family Id (Low)",
		"ctrl-char-low\tBad\x07Name (Low)",
		`too-long-low\t${name129} (Low)`,
		`exact-128-low\t  ${name128}  (Low)`,
	].join("\n");
	assert.deepEqual(parseAgyModels(stdout), [
		["exact-128", name128, ["low"]],
	]);

	const hundred = Array.from({ length: 100 }, (_, i) => `fam-${i}-low\tFamily ${i} (Low)`).join("\n");
	assert.equal(parseAgyModels(hundred).length, 100);

	const hundredOne = Array.from({ length: 101 }, (_, i) => `fam-${i}-low\tFamily ${i} (Low)`).join("\n");
	assert.throws(() => parseAgyModels(hundredOne));
});

// plan 058 part 1 rule 2: currentAntigravityModels falls back to ANTIGRAVITY_MODELS before discovery
test("currentAntigravityModels returns bundled ANTIGRAVITY_MODELS before any discovery", () => {
	assert.deepEqual(currentAntigravityModels(), ANTIGRAVITY_MODELS);
});

// plan 058 part 1 rules 2, 3, 5, 6: updated outcome, default entry first, provider.getModels() live update, atomic saved file
test("refreshAntigravityModels updates currentAntigravityModels with default first, updates existing provider, and writes antigravity-models.json", async () => {
	writeSettings({ antigravity: { enabled: true } });
	const provider = createAntigravityProvider(streamAntigravity);
	assert.deepEqual(provider.getModels(), ANTIGRAVITY_MODELS);

	const discoveredStdout = [
		"gemini-4-neon-low\tGemini 4 Neon (Low)",
		"gemini-4-neon-max\tGemini 4 Neon (Max)",
		"claude-opus-5-5-medium\tClaude Opus 5.5 (Medium)",
	].join("\n");

	const outcome = await refreshAntigravityModels(async () => discoveredStdout);
	assert.equal(outcome, "updated");

	const models = currentAntigravityModels();
	assert.deepEqual(
		models.map((m) => [m.id, m.name, getSupportedThinkingLevels(m)]),
		[
			["default", "Antigravity · CLI default", ["low", "medium", "high"]],
			["gemini-4-neon", "Gemini 4 Neon", ["low", "max"]],
			["claude-opus-5-5", "Claude Opus 5.5", ["medium"]],
		],
	);
	assert.deepEqual(provider.getModels(), models);

	const neon = models[1]!;
	assert.equal(neon.api, "antigravity-cli");
	assert.equal(neon.provider, ANTIGRAVITY_PROVIDER);
	assert.equal(neon.baseUrl, "");
	assert.deepEqual(neon.input, ["text", "image"]);
	assert.equal(neon.reasoning, true);
	assert.equal(neon.contextWindow, 128_000);
	assert.equal(neon.maxTokens, 16_384);
	assert.deepEqual(neon.cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
	assert.equal(neon.thinkingLevelMap?.low, "low");
	assert.equal(neon.thinkingLevelMap?.medium, null);
	assert.equal(neon.thinkingLevelMap?.max, "max");

	assert.deepEqual(JSON.parse(fs.readFileSync(savedFile, "utf8")), {
		version: 1,
		families: [
			["gemini-4-neon", "Gemini 4 Neon", ["low", "max"]],
			["claude-opus-5-5", "Claude Opus 5.5", ["medium"]],
		],
	});
});

// plan 058 part 1 rules 5, 6: unchanged outcome and no file write when families match
test("refreshAntigravityModels returns unchanged without rewriting when families match current list", async () => {
	writeSettings({ antigravity: { enabled: true } });
	const sentinelTime = new Date(1_000_000);
	fs.utimesSync(savedFile, sentinelTime, sentinelTime);
	const beforeMtime = fs.statSync(savedFile).mtimeMs;

	const sameStdout = [
		"gemini-4-neon-low\tGemini 4 Neon (Low)",
		"gemini-4-neon-max\tGemini 4 Neon (Max)",
		"claude-opus-5-5-medium\tClaude Opus 5.5 (Medium)",
	].join("\n");

	const outcome = await refreshAntigravityModels(async () => sameStdout);
	assert.equal(outcome, "unchanged");
	assert.equal(fs.statSync(savedFile).mtimeMs, beforeMtime);
});

// plan 058 part 1 rules 4, 6: failure on non-zero exit, empty output, or zero families returns failed and keeps current list
test("refreshAntigravityModels returns failed and keeps current list on runner error, empty output, or zero families", async () => {
	writeSettings({ antigravity: { enabled: true } });
	const before = currentAntigravityModels().map((m) => m.id);

	assert.equal(await refreshAntigravityModels(async () => { throw new Error("exit code 1"); }), "failed");
	assert.equal(await refreshAntigravityModels(async () => ""), "failed");
	assert.equal(await refreshAntigravityModels(async () => "Fetching available models...\norchestrator\tOrchestrator\n"), "failed");
	assert.deepEqual(currentAntigravityModels().map((m) => m.id), before);

	await assert.rejects(() => discoverAntigravityModels(async () => ""));
	await assert.rejects(() => discoverAntigravityModels(async () => "orchestrator\tOrchestrator\n"));
});

// plan 058 part 1 rule 6: concurrent calls share one in-flight run
test("concurrent refreshAntigravityModels calls share a single CLI run", async () => {
	writeSettings({ antigravity: { enabled: true } });
	let calls = 0;
	let release!: (stdout: string) => void;
	const pending = new Promise<string>((resolve) => { release = resolve; });
	const runner = () => {
		calls++;
		return pending;
	};

	const first = refreshAntigravityModels(runner);
	const second = refreshAntigravityModels(runner);
	release("gemini-4-carbon-high\tGemini 4 Carbon (High)\n");

	assert.deepEqual(await Promise.all([first, second]), ["updated", "updated"]);
	assert.equal(calls, 1);
});

// plan 058 part 1 rule 6: disabled outcome when antigravityAvailable() is false without running CLI
test("refreshAntigravityModels returns disabled without calling runner when Antigravity is off", async () => {
	writeSettings({ antigravity: { enabled: false } });
	let calls = 0;
	const outcome = await refreshAntigravityModels(async () => {
		calls++;
		return "gemini-4-neon-low\tGemini 4 Neon (Low)\n";
	});
	assert.equal(outcome, "disabled");
	assert.equal(calls, 0);
});

// plan 058 part 1 rule 6: disabled also when Antigravity is on but no binary exists
test("refreshAntigravityModels returns disabled without calling runner when the binary is missing", async () => {
	writeSettings({ antigravity: { enabled: true } });
	const saved = process.env.LH_AGY_BINARY;
	process.env.LH_AGY_BINARY = path.join(scratch, "no-such-agy");
	try {
		let calls = 0;
		const outcome = await refreshAntigravityModels(async () => {
			calls++;
			return "gemini-4-neon-low\tGemini 4 Neon (Low)\n";
		});
		assert.equal(outcome, "disabled");
		assert.equal(calls, 0);
	} finally {
		process.env.LH_AGY_BINARY = saved;
	}
});

// plan 058 part 1 rule 6: a failed check logs one console.warn line
test("refreshAntigravityModels logs one console.warn line on failure", async () => {
	writeSettings({ antigravity: { enabled: true } });
	const original = console.warn;
	const lines: unknown[][] = [];
	console.warn = (...args: unknown[]) => { lines.push(args); };
	try {
		assert.equal(await refreshAntigravityModels(async () => { throw new Error("boom"); }), "failed");
	} finally {
		console.warn = original;
	}
	assert.equal(lines.length, 1);
});

// plan 058 part 1 rule 4: runs `<binary> models` with the chat environment minus the API-key variables; failures throw
test("discoverAntigravityModels runs '<binary> models' with credentials stripped and throws on CLI failures", async () => {
	if (process.platform === "win32") return;
	const dump = path.join(scratch, "dump.txt");
	const script = (name: string, body: string) => {
		const file = path.join(scratch, name);
		fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
		return file;
	};
	const stripped = ["GEMINI_API_KEY", "GOOGLE_API_KEY", "AGY_ADC_AUTH", "GOOGLE_GENAI_USE_VERTEXAI", "GOOGLE_APPLICATION_CREDENTIALS"];
	const savedEnv = { ...process.env };
	for (const key of stripped) process.env[key] = "secret";
	try {
		process.env.LH_AGY_BINARY = script("agy-ok", `echo "$1" > "${dump}"\necho "GEMINI=$GEMINI_API_KEY GOOGLE=$GOOGLE_API_KEY ADC=$AGY_ADC_AUTH VERTEX=$GOOGLE_GENAI_USE_VERTEXAI CRED=$GOOGLE_APPLICATION_CREDENTIALS" >> "${dump}"\nprintf 'Fetching available models...\\ngemini-4-neon-low\\tGemini 4 Neon (Low)\\n'`);
		assert.deepEqual(await discoverAntigravityModels(), [["gemini-4-neon", "Gemini 4 Neon", ["low"]]]);
		assert.equal(fs.readFileSync(dump, "utf8"), "models\nGEMINI= GOOGLE= ADC= VERTEX= CRED=\n");

		process.env.LH_AGY_BINARY = script("agy-fail", "exit 3");
		await assert.rejects(() => discoverAntigravityModels());

		process.env.LH_AGY_BINARY = script("agy-empty", "echo 'Fetching available models...'");
		await assert.rejects(() => discoverAntigravityModels());

		process.env.LH_AGY_BINARY = script("agy-big", `head -c 300000 /dev/zero | tr '\\0' 'a'`);
		await assert.rejects(() => discoverAntigravityModels());

		process.env.LH_AGY_BINARY = script("agy-many", `i=0\nwhile [ $i -lt 101 ]; do printf 'fam-%s-low\\tFamily %s (Low)\\n' $i $i; i=$((i+1)); done`);
		await assert.rejects(() => discoverAntigravityModels());

		process.env.LH_AGY_BINARY = path.join(scratch, "no-such-agy");
		await assert.rejects(() => discoverAntigravityModels());
	} finally {
		for (const key of stripped) {
			if (savedEnv[key] === undefined) delete process.env[key];
			else process.env[key] = savedEnv[key];
		}
		process.env.LH_AGY_BINARY = fakeAgy;
	}
});

// plan 058 part 1 rule 3: stream.ts takes the fallback model's thinkingLevelMap from currentAntigravityModels()
test("stream fallback sends --effort from the current list's thinkingLevelMap", async () => {
	writeSettings({ antigravity: { enabled: true } });
	assert.equal(await refreshAntigravityModels(async () => "gemini-4-neon-high\tGemini 4 Neon (High)\n"), "updated");
	assert.equal(await refreshAntigravityModels(async () => "gemini-4-neon-high\tGemini 4 Neon (High)\nclaude-sonnet-5-5-high\tClaude Sonnet 5.5 (High)\n"), "updated");

	const tool: Tool = { name: "quiz", description: "Ask a quiz", parameters: { type: "object", properties: { question: { type: "string" } }, required: ["question"] } };
	const context = normalizeContext({ systemPrompt: "Teach", tools: [tool], messages: [{ role: "user", content: "Hi", timestamp: 0 }] });
	const payloads = [
		{ status: "SUCCESS", usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0 } },
		{ status: "SUCCESS", structured_output: { text: "Fallback ok", toolCalls: [] }, usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0 } },
	];
	const calls: string[][] = [];
	const run: RunAntigravity = (_binary, args) => {
		calls.push(args);
		const lines = JSON.stringify({ event: "result", result: payloads[calls.length - 1] }) + "\n";
		return spawn(process.execPath, ["-e", `process.stdin.resume(); process.stdin.on('end', () => { process.stdout.write(${JSON.stringify(lines)}); });`], { stdio: "pipe" });
	};

	const neon = currentAntigravityModels().find((m) => m.id === "gemini-4-neon")!;
	await createAntigravityStream(run, () => fakeAgy)(neon, context, { reasoning: "high" }).result();
	assert.equal(calls.length, 2);
	const at = calls[1]!.indexOf("--effort");
	assert.ok(at >= 0);
	assert.equal(calls[1]![at + 1], "high");
});

// plan 058 part 1 rule 3: stream.ts looks up fallback thinkingLevelMap in currentAntigravityModels() and omits --effort if absent
test("stream fallback omits --effort when fallback model is absent from currentAntigravityModels", async () => {
	writeSettings({ antigravity: { enabled: true } });
	assert.equal(await refreshAntigravityModels(async () => "gemini-4-neon-high\tGemini 4 Neon (High)\n"), "updated");

	const tool: Tool = { name: "quiz", description: "Ask a quiz", parameters: { type: "object", properties: { question: { type: "string" } }, required: ["question"] } };
	const context = normalizeContext({ systemPrompt: "Teach", tools: [tool], messages: [{ role: "user", content: "Hi", timestamp: 0 }] });
	const payloads = [
		{ status: "SUCCESS", usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0 } },
		{ status: "SUCCESS", structured_output: { text: "Fallback ok", toolCalls: [] }, usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0 } },
	];
	const calls: string[][] = [];
	const run: RunAntigravity = (_binary, args) => {
		calls.push(args);
		const lines = JSON.stringify({ event: "result", result: payloads[calls.length - 1] }) + "\n";
		return spawn(process.execPath, ["-e", `process.stdin.resume(); process.stdin.on('end', () => { process.stdout.write(${JSON.stringify(lines)}); });`], { stdio: "pipe" });
	};

	const neon = currentAntigravityModels().find((m) => m.id === "gemini-4-neon")!;
	const result = await createAntigravityStream(run, () => fakeAgy)(neon, context, { reasoning: "high" }).result();
	assert.equal(result.stopReason, "stop");
	assert.equal(calls.length, 2);
	assert.ok(calls[0]!.includes("--effort"));
	assert.ok(!calls[1]!.includes("--effort"));
});

// plan 058 part 1 rules 5, 6: saved file validation, 256 KB limit, version 1 check, and idempotent initialization
test("initializeAntigravityModels restores valid saved file idempotently and falls back to bundled list on corrupt, wrong-version, invalid, or >256 KB files", () => {
	function runInitInSubprocess(fileContent: string | null): string[] {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-agy-init-"));
		try {
			if (fileContent !== null) {
				fs.writeFileSync(path.join(dir, "antigravity-models.json"), fileContent);
			}
			const res = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
				const { initializeAntigravityModels } = await import("./src/server/antigravity-models.ts");
				const { currentAntigravityModels } = await import("./src/agent/antigravity/provider.ts");
				initializeAntigravityModels();
				initializeAntigravityModels();
				console.log(JSON.stringify(currentAntigravityModels().map((m) => m.id)));
			`], { env: { ...process.env, LH_DATA_DIR: dir }, encoding: "utf8", timeout: 15_000 });
			assert.equal(res.status, 0, res.stderr);
			return JSON.parse(res.stdout) as string[];
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	}

	const bundledIds = ANTIGRAVITY_MODELS.map((m) => m.id);

	assert.deepEqual(
		runInitInSubprocess(JSON.stringify({ version: 1, families: [["gemini-4-neon", "Gemini 4 Neon", ["low", "xhigh"]]] })),
		["default", "gemini-4-neon"],
	);
	assert.deepEqual(runInitInSubprocess("{not-json"), bundledIds);
	assert.deepEqual(runInitInSubprocess(JSON.stringify({ version: 2, families: [["gemini-4-neon", "Gemini 4 Neon", ["low"]]] })), bundledIds);
	assert.deepEqual(runInitInSubprocess(JSON.stringify({ version: 1, families: [["Bad_Id", "Bad", ["low"]]] })), bundledIds);
	assert.deepEqual(runInitInSubprocess(" ".repeat(256 * 1024 + 1)), bundledIds);
	assert.deepEqual(runInitInSubprocess(null), bundledIds);
	const saved = (family: unknown) => JSON.stringify({ version: 1, families: [family] });
	assert.deepEqual(runInitInSubprocess(saved(["gemini-4-neon", "N".repeat(129), ["low"]])), bundledIds);
	assert.deepEqual(runInitInSubprocess(saved(["gemini-4-neon", "Bad\u0007Name", ["low"]])), bundledIds);
	assert.deepEqual(runInitInSubprocess(saved(["gemini-4-neon", "Gemini 4 Neon", ["ultra"]])), bundledIds);
	assert.deepEqual(
		runInitInSubprocess(JSON.stringify({ version: 1, families: Array.from({ length: 101 }, (_, i) => [`fam-${i}`, `Family ${i}`, ["low"]]) })),
		bundledIds,
	);
});

// plan 058 part 1 rule 1: first-seen display name wins when rows for one family disagree
test("parseAgyModels keeps the first-seen display name when rows for a family disagree", () => {
	const stdout = [
		"gemini-4-neon-low\tGemini 4 Neon (Low)",
		"gemini-4-neon-high\tGemini 4 Neon Renamed (High)",
	].join("\n");
	assert.deepEqual(parseAgyModels(stdout), [
		["gemini-4-neon", "Gemini 4 Neon", ["low", "high"]],
	]);
});

// plan 058 part 1 rule 4: stream.ts strips all AGY_STRIPPED_ENV variables from the CLI environment
test("createAntigravityStream strips API-key and ADC variables including GEMINI_API_KEY", async () => {
	const stripped = ["GEMINI_API_KEY", "GOOGLE_API_KEY", "AGY_ADC_AUTH", "GOOGLE_GENAI_USE_VERTEXAI", "GOOGLE_APPLICATION_CREDENTIALS"];
	const savedEnv: Record<string, string | undefined> = {};
	for (const key of stripped) {
		savedEnv[key] = process.env[key];
		process.env[key] = "secret";
	}
	try {
		const context = normalizeContext({ systemPrompt: "Teach", tools: [], messages: [{ role: "user", content: "Hi", timestamp: 0 }] });
		let seenEnv: NodeJS.ProcessEnv | undefined;
		const lines = JSON.stringify({ event: "result", result: { status: "SUCCESS", structured_output: { text: "Ok", toolCalls: [] }, usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0 } } }) + "\n";
		const run: RunAntigravity = (_binary, _args, options) => {
			seenEnv = options.env;
			return spawn(process.execPath, ["-e", `process.stdin.resume(); process.stdin.on('end', () => { process.stdout.write(${JSON.stringify(lines)}); });`], { stdio: "pipe" });
		};
		const result = await createAntigravityStream(run, () => fakeAgy)(ANTIGRAVITY_MODELS[0]!, context).result();
		assert.equal(result.stopReason, "stop");
		assert.ok(seenEnv);
		for (const key of stripped) {
			assert.equal(key in seenEnv, false, `${key} should be stripped`);
		}
	} finally {
		for (const key of stripped) {
			if (savedEnv[key] === undefined) delete process.env[key];
			else process.env[key] = savedEnv[key];
		}
	}
});

// plan 058 part 1 rule 5: saved file of exact 256 KB limit is accepted (not treated as oversized)
test("initializeAntigravityModels accepts a valid saved file of exactly 256 KB", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-agy-init-max-"));
	try {
		const payload = JSON.stringify({ version: 1, families: [["gemini-4-neon", "Gemini 4 Neon", ["low"]]] });
		const exact = payload + " ".repeat(256 * 1024 - Buffer.byteLength(payload));
		assert.equal(Buffer.byteLength(exact), 256 * 1024);
		fs.writeFileSync(path.join(dir, "antigravity-models.json"), exact);
		const res = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
			const { initializeAntigravityModels } = await import("./src/server/antigravity-models.ts");
			const { currentAntigravityModels } = await import("./src/agent/antigravity/provider.ts");
			initializeAntigravityModels();
			console.log(JSON.stringify(currentAntigravityModels().map((m) => m.id)));
		`], { env: { ...process.env, LH_DATA_DIR: dir }, encoding: "utf8", timeout: 15_000 });
		assert.equal(res.status, 0, res.stderr);
		assert.deepEqual(JSON.parse(res.stdout), ["default", "gemini-4-neon"]);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});
